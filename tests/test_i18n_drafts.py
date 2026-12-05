"""End-to-end tests for the draft static-site localizer (stdlib only)."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "generate_i18n_drafts.py"


class DraftGeneratorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.site = self.root / "filfil-site"
        (self.site / "contact-us").mkdir(parents=True)
        self.home = self.site / "index.html"
        self.contact = self.site / "contact-us" / "index.html"
        self.home.write_text('''<!DOCTYPE html>
<html lang="fa" dir="rtl"><head>
<title>خانه</title><meta name="description" content="توضیح &amp; بیشتر">
<meta name="DC.Subject" content="پوره آووکادو"><meta itemprop="name" content="خانه">
<link rel="canonical" href="/index.html"><link rel="stylesheet" href="/Content/main.css">
<style>.x:before { content: "فارسی"; }</style></head>
<body><!-- خانه --><script>const text = "خانه";</script>
<p title="عنوان">سلام &amp; دنیا <strong>زیبا</strong></p>
<img src="/assets/a.png" alt="تصویر"><input placeholder="جستجو" value="ارسال" data-val-required="وارد کنید">
<a data-btn-alt="ادامه مطلب" href="/contact-us/index.html?x=1#top">تماس</a>
<a href="https://filfilworld.com/contact-us/index.html">تماس</a>
<a href="https://example.com/out">external</a>
<ul class="submenu-flag"><li><a><span>FA</span></a></li><li><a href="https://en.filfilworld.com/"><span>EN</span></a></li><li><a href="https://ar.filfilworld.com/"><span>AR</span></a></li><li><a href="https://de.filfilworld.com/"><span>DE</span></a></li></ul>
</body></html>''', encoding="utf-8")
        self.contact.write_text('<!DOCTYPE html><html lang="fa" dir="rtl"><head><title>تماس</title></head><body><a href="/index.html">خانه</a></body></html>', encoding="utf-8")
        self.translations = {
            "خانه": ["Home", "الرئيسية", "Startseite"],
            "توضیح & بیشتر": ["More & <info>", "معلومات", "Mehr"],
            "عنوان": ["a \"quote\" & title", "عنوان", "Titel"],
            "سلام & دنیا": ["Hello & world", "مرحبا بالعالم", "Hallo Welt"],
            "زیبا": ["beautiful", "جميل", "schön"],
            "تصویر": ["an image", "صورة", "Bild"],
            "جستجو": ["Search", "بحث", "Suche"],
            "ارسال": ["Submit", "إرسال", "Senden"],
            "تماس": ["Contact", "اتصال", "Kontakt"],
            "پوره آووکادو": ["Avocado purée", "هريس الأفوكادو", "Avocadopüree"],
            "وارد کنید": ["Enter this field", "أدخل هذا الحقل", "Feld eingeben"],
            "ادامه مطلب": ["Read more", "اقرأ المزيد", "Weiterlesen"],
        }
        self.dictionary = self.root / "dictionary.json"
        self.save_dictionary()

    def save_dictionary(self):
        self.dictionary.write_text(json.dumps({key: dict(zip(("en", "ar", "de"), values)) for key, values in self.translations.items()}, ensure_ascii=False), encoding="utf-8")

    def run_generator(self, *args):
        return subprocess.run([sys.executable, str(SCRIPT), "--site-dir", str(self.site), *args], capture_output=True, text=True)

    def test_extract_unique_visible_and_metadata_strings_not_scripts_or_comments(self):
        result = self.run_generator("--extract")
        self.assertEqual(result.returncode, 0, result.stderr)
        extracted = json.loads(result.stdout)
        self.assertEqual(set(extracted), set(self.translations))
        self.assertEqual(extracted.count("خانه"), 1)

    def test_preserves_nontext_and_escapes_translations(self):
        result = self.run_generator("--dictionary", str(self.dictionary), "--locale", "en")
        self.assertEqual(result.returncode, 0, result.stderr)
        output = (self.site / "en" / "index.html").read_text(encoding="utf-8")
        self.assertIn('<!-- خانه --><script>const text = "خانه";</script>', output)
        self.assertIn('<style>.x:before { content: "فارسی"; }</style>', output)
        self.assertIn('<link rel="stylesheet" href="/Content/main.css">', output)
        self.assertIn('<img src="/assets/a.png" alt="an image">', output)
        self.assertIn('content="More &amp; &lt;info&gt;"', output)
        self.assertIn('content="Avocado purée"', output)
        self.assertIn('data-val-required="Enter this field"', output)
        self.assertIn('data-btn-alt="Read more"', output)
        self.assertIn('title="a &quot;quote&quot; &amp; title"', output)
        self.assertIn('Hello &amp; world <strong>beautiful</strong>', output)
        self.assertIn('href="https://example.com/out"', output)
        self.assertEqual(self.home.read_text(encoding="utf-8").count('<title>خانه</title>'), 1)

    def test_routes_and_switches_resolve_to_same_page_in_available_locales(self):
        result = self.run_generator("--dictionary", str(self.dictionary), "--locale", "all")
        self.assertEqual(result.returncode, 0, result.stderr)
        for locale in ("en", "ar", "de"):
            self.assertTrue((self.site / locale / "contact-us" / "index.html").exists())
            output = (self.site / locale / "index.html").read_text(encoding="utf-8")
            self.assertIn(f'href="/{locale}/contact-us/index.html?x=1#top"', output)
            self.assertIn(f'href="https://filfilworld.com/{locale}/contact-us/index.html"', output)
            self.assertIn('href="/index.html"><span>FA</span>', output)
            for target in ("en", "ar", "de"):
                self.assertIn(f'href="/{target}/index.html"><span>{target.upper()}</span>', output)
            self.assertNotIn('https://en.filfilworld.com/', output)

    def test_relative_directory_and_fragment_links_keep_their_destinations(self):
        self.contact.write_text(self.contact.read_text(encoding="utf-8").replace(
            '</body>', '<a href="../">خانه</a><a href="../index.html#section">خانه</a>'
            '<a href="/contact-us/?q=1&amp;x=2">تماس</a>'
            '<a href="mailto:test@example.com">email</a></body>'), encoding="utf-8")
        result = self.run_generator("--dictionary", str(self.dictionary), "--locale", "en")
        self.assertEqual(result.returncode, 0, result.stderr)
        output = (self.site / "en" / "contact-us" / "index.html").read_text(encoding="utf-8")
        self.assertIn('href="/en/index.html#section"', output)
        self.assertIn('href="/en/contact-us/index.html?q=1&amp;x=2"', output)
        self.assertIn('href="/en/index.html"', output)
        self.assertIn('href="mailto:test@example.com"', output)

    def test_language_direction_and_absolute_seo_links_on_each_route(self):
        result = self.run_generator("--dictionary", str(self.dictionary), "--locale", "all")
        self.assertEqual(result.returncode, 0, result.stderr)
        for locale in ("en", "ar", "de"):
            output = (self.site / locale / "contact-us" / "index.html").read_text(encoding="utf-8")
            self.assertIn(f'<html lang="{locale}" dir="{"rtl" if locale == "ar" else "ltr"}">', output)
            self.assertIn(f'<link rel="canonical" href="https://filfilworld.com/{locale}/contact-us/">', output)
            self.assertIn('<link rel="alternate" hreflang="fa" href="https://filfilworld.com/contact-us/">', output)
            for target in ("en", "ar", "de"):
                self.assertIn(f'<link rel="alternate" hreflang="{target}" href="https://filfilworld.com/{target}/contact-us/">', output)
            self.assertNotIn('href="/index.html"><link', output)

    def test_reserved_characters_in_page_paths_remain_crawlable(self):
        special = self.site / 'mag' / 'detail' / 'روغن یا پوره؟ "یه طناب کشی خوشمزه"' / 'index.html'
        special.parent.mkdir(parents=True)
        special.write_text('''<!DOCTYPE html><html lang="fa" dir="rtl"><head><title>خانه</title></head><body>
<a href="/mag/detail/روغن یا پوره؟ &quot;یه طناب کشی خوشمزه&quot;/index.html">خانه</a>
<ul class="submenu-flag"><li><a><span>FA</span></a></li><li><a href="https://en.filfilworld.com/"><span>EN</span></a></li></ul>
</body></html>''', encoding='utf-8')
        result = self.run_generator('--dictionary', str(self.dictionary), '--locale', 'en')
        self.assertEqual(result.returncode, 0, result.stderr)
        output = (self.site / 'en' / special.relative_to(self.site)).read_text(encoding='utf-8')
        self.assertIn('%D8%9F', output)
        self.assertIn('%22', output)
        self.assertNotIn('href="/en/mag/detail/روغن یا پوره؟ ', output)
        self.assertIn('href="/en/mag/detail/', output)

    def test_missing_translation_aborts_before_writing_any_page(self):
        del self.translations["زیبا"]
        self.save_dictionary()
        result = self.run_generator("--dictionary", str(self.dictionary), "--locale", "all")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("زیبا", result.stderr)
        self.assertFalse((self.site / "en").exists())
        self.assertFalse((self.site / "ar").exists())

    def test_selected_locale_only_requires_its_own_translation_and_alternates(self):
        self.dictionary.write_text(json.dumps({key: {"en": values[0]} for key, values in self.translations.items()}, ensure_ascii=False), encoding="utf-8")
        result = self.run_generator("--dictionary", str(self.dictionary), "--locale", "en")
        self.assertEqual(result.returncode, 0, result.stderr)
        output = (self.site / "en" / "index.html").read_text(encoding="utf-8")
        self.assertNotIn('hreflang="ar"', output)
        self.assertNotIn('https://ar.filfilworld.com/', output)
        self.assertNotIn('<span>AR</span>', output)


if __name__ == "__main__":
    unittest.main()
