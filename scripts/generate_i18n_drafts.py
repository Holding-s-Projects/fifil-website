#!/usr/bin/env python3
"""Generate review-only localized HTML from exact Persian-string translations.

Usage: python scripts/generate_i18n_drafts.py --site-dir filfil-site --extract
       python scripts/generate_i18n_drafts.py --site-dir filfil-site --dictionary translations.json --locale all

--extract writes a sorted JSON array of unique visible strings to stdout. No source
pages or assets are edited. Generated locale directories are not included as inputs.
"""

import argparse
import html
import json
import posixpath
import re
import sys
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit, urlunsplit


LOCALES = ("en", "ar", "de")
ORIGIN = "https://filfilworld.com"
PERSIAN = re.compile(r"[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\u200c]")
# Preserve original tag spelling, whitespace, comments, and raw script/style bytes.
TOKEN = re.compile(r'''<!--.*?-->|<!\[CDATA\[.*?\]\]>|<(?:(?:"[^"]*"|'[^']*'|[^'">])*)>''', re.S)
ATTR = re.compile(r'''(?P<name>[\w:-]+)(?P<eq>\s*=\s*)(?:(?P<quote>["'])(?P<value>.*?)(?P=quote)|(?P<bare>[^\s>]+))''', re.S)
LANG_MENU = re.compile(r'(<ul\b[^>]*\bclass\s*=\s*["\'][^"\']*\bsubmenu-flag\b[^"\']*["\'][^>]*>)(.*?)(</ul\s*>)', re.I | re.S)
LANG_ITEM = re.compile(r'<li\b[^>]*>\s*<a\b[^>]*>\s*<span\b[^>]*>\s*(FA|EN|AR|DE)\s*</span>\s*</a>\s*</li>', re.I | re.S)


def pages_in(site):
    return sorted(p for p in site.rglob("index.html") if not set(p.relative_to(site).parts).intersection(LOCALES))


def route_of(page, site):
    return "/" + page.relative_to(site).as_posix()


def local_url(route, locale):
    return "/" + locale + route if locale else route


def absolute_url(route, locale=None):
    canonical_route = route[:-len("index.html")] if route.endswith("index.html") else route
    return ORIGIN + quote(local_url(canonical_route, locale), safe="/%()!$&+,;=:@")


def translate_piece(value, locale, dictionary, found, missing):
    """Keep whitespace outside a dictionary key; compare decoded visible text."""
    decoded = html.unescape(value)
    key = decoded.strip()
    if not PERSIAN.search(key):
        return value
    found.add(key)
    if locale is None:
        return value
    translation = dictionary.get(key, {}).get(locale)
    if not isinstance(translation, str) or not translation.strip() or (locale != "ar" and PERSIAN.search(translation)):
        missing.add(key)
        return value
    prefix = decoded[:len(decoded) - len(decoded.lstrip())]
    suffix = decoded[len(decoded.rstrip()):]
    return html.escape(prefix + translation + suffix, quote=True)


def attributes(tag):
    """Read attributes after the tag name without parsing/reformatting HTML."""
    opening = re.match(r"<\s*([\w:-]+)\b", tag)
    if not opening:
        return None, {}
    values = {m.group("name").lower(): html.unescape(m.group("value") if m.group("quote") else m.group("bare"))
              for m in ATTR.finditer(tag, opening.end())}
    return opening.group(1).lower(), values


def link_route(href, current_route, routes):
    parts = urlsplit(href)
    if parts.netloc and parts.netloc.lower() not in ("filfilworld.com", "www.filfilworld.com"):
        return None
    if parts.scheme and parts.scheme not in ("http", "https"):
        return None
    if not parts.path and not parts.netloc and href.startswith("#"):
        return None
    path = unquote(parts.path)
    if not path.startswith("/"):
        path = posixpath.join(posixpath.dirname(current_route), path)
    path = posixpath.normpath(path)
    if path == "/" or parts.path.endswith("/"):
        path = path.rstrip("/") + "/index.html"
    return path if path in routes else None


def localize_href(href, current_route, locale, routes):
    parts = urlsplit(href)
    host = parts.netloc.lower()
    if host in {f"{l}.filfilworld.com" for l in LOCALES}:
        target = host.split(".")[0]
        return quote(local_url(current_route, target), safe="/%()!$&+,;=:@") if target in routes["available"] else "#"
    target_route = link_route(href, current_route, routes["pages"])
    if target_route is None:
        return href
    new_path = quote(local_url(target_route, locale), safe="/%()!$&+,;=:@")
    return urlunsplit((parts.scheme, parts.netloc, new_path, parts.query, parts.fragment))


def transform_tag(tag, locale, dictionary, found, missing, current_route, routes):
    name, attrs = attributes(tag)
    if name is None:
        return tag
    if name == "link" and "canonical" in attrs.get("rel", "").lower().split():
        return ""  # SEO links are added together before </head>.
    if name == "html":
        tag = re.sub(r'\blang\s*=\s*(["\']).*?\1', f'lang="{locale}"', tag, count=1, flags=re.I | re.S)
        tag = re.sub(r'\bdir\s*=\s*(["\']).*?\1', f'dir="{"rtl" if locale == "ar" else "ltr"}"', tag, count=1, flags=re.I | re.S)
        if "lang" not in attrs:
            tag = tag[:-1] + f' lang="{locale}">'
        if "dir" not in attrs:
            tag = tag[:-1] + f' dir="{"rtl" if locale == "ar" else "ltr"}">'
    def replace_attr(match):
        key = match.group("name").lower()
        original = match.group("value") if match.group("quote") else match.group("bare")
        value = original
        is_metadata = name == "meta" and key == "content"
        is_message = key == "data-btn-alt" or key in (
            "data-val-required", "data-val-number", "data-val-regex", "data-val-length",
            "data-val-maxlength", "data-val-minlength")
        if key in ("title", "alt", "placeholder", "value", "aria-label") or is_metadata or is_message:
            value = translate_piece(original, locale, dictionary, found, missing)
        if key == "href" and name in ("a", "area") and locale:
            value = html.escape(localize_href(html.unescape(original), current_route, locale, routes), quote=True)
        if value == original:
            return match.group()
        quote_char = match.group("quote") or '"'
        return match.group("name") + match.group("eq") + quote_char + value + quote_char
    return ATTR.sub(replace_attr, tag, count=0) if name != "html" else ATTR.sub(replace_attr, tag)


def switch_links(markup, route, available):
    def menu(match):
        def item(m):
            target = m.group(1).lower()
            if target != "fa" and target not in available:
                return ""
            href = quote(local_url(route, None if target == "fa" else target), safe="/%()!$&+,;=:@")
            item_html = m.group()
            if re.search(r'<a\b[^>]*\bhref=', item_html, re.I):
                return re.sub(r'(<a\b[^>]*\bhref\s*=\s*)(["\']).*?\2',
                              lambda a: a.group(1) + a.group(2) + href + a.group(2), item_html, count=1, flags=re.I | re.S)
            return re.sub(r'<a\b', '<a href="' + href + '"', item_html, count=1, flags=re.I)
        return match.group(1) + LANG_ITEM.sub(item, match.group(2)) + match.group(3)
    return LANG_MENU.sub(menu, markup)


def seo_tags(route, locale, available):
    entries = [f'<link rel="canonical" href="{absolute_url(route, locale)}">',
               f'<link rel="alternate" hreflang="fa" href="{absolute_url(route)}">']
    entries.extend(f'<link rel="alternate" hreflang="{language}" href="{absolute_url(route, language)}">'
                   for language in available)
    return "\n" + "\n".join(entries) + "\n"


def process(source, locale, dictionary, route, routes):
    found, missing = set(), set()
    output = []
    position = 0
    raw = None
    for token in TOKEN.finditer(source):
        text = source[position:token.start()]
        output.append(text if raw else translate_piece(text, locale, dictionary, found, missing))
        tag = token.group()
        name, _ = attributes(tag)
        if raw:
            if re.match(r"</\s*" + raw + r"\s*>", tag, re.I):
                raw = None
            output.append(tag)
        elif tag.startswith(("<!--", "<!")) or tag.startswith("</"):
            output.append(tag)
        else:
            output.append(transform_tag(tag, locale, dictionary, found, missing, route, routes))
            if name in ("script", "style"):
                raw = name
        position = token.end()
    output.append(source[position:] if raw else translate_piece(source[position:], locale, dictionary, found, missing))
    result = "".join(output)
    if locale:
        result = switch_links(result, route, routes["available"])
        result, count = re.subn(r"</head\s*>", lambda m: seo_tags(route, locale, routes["available"]) + m.group(),
                                result, count=1, flags=re.I)
        if count != 1:
            raise ValueError(f"missing </head> in {route}")
    return result, found, missing


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site-dir", type=Path, required=True)
    parser.add_argument("--dictionary", type=Path, help="JSON mapping exact Persian strings to en/ar/de strings")
    parser.add_argument("--locale", choices=(*LOCALES, "all"), default="all")
    parser.add_argument("--extract", action="store_true", help="print unique strings as JSON; no writes")
    args = parser.parse_args()
    if not args.site_dir.is_dir():
        parser.error("--site-dir must be a directory")
    if not args.extract and not args.dictionary:
        parser.error("--dictionary is required unless --extract is used")
    pages = pages_in(args.site_dir)
    routes = {route_of(page, args.site_dir) for page in pages}
    requested = LOCALES if args.locale == "all" else (args.locale,)
    dictionary = {} if args.extract else json.loads(args.dictionary.read_text(encoding="utf-8"))
    if not isinstance(dictionary, dict) or any(not isinstance(value, dict) for value in dictionary.values()):
        parser.error("dictionary must map source strings to locale objects")
    context = {"pages": routes, "available": requested}
    generated, extracted, missing = {}, set(), {}
    for page in pages:
        source = page.read_text(encoding="utf-8")
        route = route_of(page, args.site_dir)
        for locale in (() if args.extract else requested) or (None,):
            result, found, absent = process(source, locale, dictionary, route, context)
            extracted.update(found)
            if absent:
                missing.setdefault(locale, set()).update(absent)
            if locale:
                generated[args.site_dir / locale / page.relative_to(args.site_dir)] = result
    if args.extract:
        print(json.dumps(sorted(extracted), ensure_ascii=False, indent=2))
        return 0
    if missing:
        for locale, words in missing.items():
            print(f"Missing {locale} translations ({len(words)}): " + ", ".join(sorted(words)), file=sys.stderr)
        return 1
    for path, content in generated.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
    print(f"Generated {len(generated)} draft pages for {', '.join(requested)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
