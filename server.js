import http from 'node:http';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(process.env.FILFIL_SITE_DIR || 'filfil-site');
const dataDir = path.resolve(process.env.FILFIL_DATA_DIR || 'data');
const host = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT || 8080);
const trustProxy = process.env.FILFIL_TRUST_PROXY === '1';
const siteOrigin = 'https://filfilworld.com';
const maxBody = 6 * 1024 * 1024;
await fs.mkdir(dataDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, 'filfil.sqlite'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS submissions (
 id INTEGER PRIMARY KEY, kind TEXT NOT NULL, page TEXT NOT NULL,
 fields TEXT NOT NULL, attachment_name TEXT, attachment_type TEXT,
 attachment BLOB, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS ratings (
 id INTEGER PRIMARY KEY, product_id TEXT NOT NULL, rating REAL NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);`);
const insertSubmission = db.prepare('INSERT INTO submissions (kind,page,fields,attachment_name,attachment_type,attachment) VALUES (?,?,?,?,?,?)');
const insertRating = db.prepare('INSERT INTO ratings (product_id,rating) VALUES (?,?)');
const attempts = new Map();
const kinds = new Map([
  ['/Contact/SendComment', 'contact'], ['/Career/Send', 'career'],
  ['/WorkWithUs/Send', 'partner'], ['/Products/SendComment', 'product-comment']
]);
const mime = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.gif':'image/gif', '.woff':'font/woff', '.woff2':'font/woff2', '.ico':'image/x-icon', '.pdf':'application/pdf', '.mp4':'video/mp4' };
const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const imageSizes = new Map();
async function imageDimensions(src) {
  if (!imageSizes.has(src)) imageSizes.set(src, (async () => {
    try {
      const target = path.resolve(root, '.' + decodeURIComponent(src));
      if (!target.startsWith(root + path.sep)) return null;
      const handle = await fs.open(target, 'r');
      const buffer = Buffer.alloc(65536);
      let bytes;
      try { ({ bytesRead: bytes } = await handle.read(buffer, 0, buffer.length, 0)); }
      finally { await handle.close(); }
      if (buffer.toString('ascii', 1, 4) === 'PNG') return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];
      if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
        const format = buffer.toString('ascii', 12, 16);
        if (format === 'VP8 ') return [buffer.readUInt16LE(26) & 0x3fff, buffer.readUInt16LE(28) & 0x3fff];
        if (format === 'VP8L') return [1 + (((buffer[22] & 0x3f) << 8) | buffer[21]), 1 + (((buffer[24] & 0x0f) << 10) | (buffer[23] << 2) | (buffer[22] >> 6))];
        if (format === 'VP8X') return [1 + buffer.readUIntLE(24, 3), 1 + buffer.readUIntLE(27, 3)];
      }
      if (buffer[0] === 0xff && buffer[1] === 0xd8) {
        for (let i = 2; i + 9 < bytes;) {
          if (buffer[i++] !== 0xff) break;
          while (buffer[i] === 0xff) i++;
          const marker = buffer[i++];
          if (marker === 0xd9 || marker === 0xda) break;
          const length = buffer.readUInt16BE(i);
          if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
            return [buffer.readUInt16BE(i + 5), buffer.readUInt16BE(i + 3)];
          if (length < 2) break;
          i += length;
        }
      }
    } catch { /* Missing or unrecognized image: leave the original markup alone. */ }
    return null;
  })());
  return imageSizes.get(src);
}
async function optimizeHome(html) {
  const tags = await Promise.all([...html.matchAll(/<img\b[^>]*>/gi)].map(async ([tag], index) => {
    const src = tag.match(/\bsrc="([^"]+)"/i)?.[1];
    const size = src?.startsWith('/') ? await imageDimensions(src) : null;
    if (size) {
      tag = tag.replace(/\s(?:width|height)="[^"]*"/gi, '');
      tag = tag.replace(/>$/, ` width="${size[0]}" height="${size[1]}">`);
    }
    if (index === 1) return tag.replace(/>$/, ' fetchpriority="high">');
    return index > 1 ? tag.replace(/>$/, ' loading="lazy">') : tag;
  }));
  let index = 0;
  return html.replace(/<img\b[^>]*>/gi, () => tags[index++]);
}
function send(res, status, body, type='text/plain; charset=utf-8', headers={}) {
  res.writeHead(status, { 'content-type':type, 'x-content-type-options':'nosniff', ...headers });
  res.end(body);
}
function clientError(res, status, message) { send(res,status,JSON.stringify({ error:message }),'application/json; charset=utf-8'); }
async function readForm(req, url) {
  const parts=[]; let size=0;
  for await (const chunk of req) { size+=chunk.length; if(size>maxBody) throw new Error('Request exceeds 6 MB'); parts.push(chunk); }
  const body=Buffer.concat(parts);
  const request=new Request(url, { method:'POST', headers:{'content-type':req.headers['content-type']||'application/x-www-form-urlencoded'}, body });
  return request.formData();
}
function rateLimit(req) {
  const fwd=trustProxy ? String(req.headers['x-forwarded-for']||'').split(',')[0].trim() : '';
  const ip=fwd||req.socket.remoteAddress||'unknown', now=Date.now();
  const recent=(attempts.get(ip)||[]).filter(t=>now-t<60000);
  if(recent.length>=8) return false;
  recent.push(now); attempts.set(ip,recent); return true;
}
function sameOrigin(req) {
  const origin=req.headers.origin;
  if(!origin) return true;
  try { return new URL(origin).host===req.headers.host; } catch { return false; }
}
function canonicalUrlFor(relative) {
  const canonicalPath=relative.endsWith('index.html') ? relative.slice(0,-10) : relative;
  return `${siteOrigin}/${canonicalPath.split('/').map(encodeURIComponent).join('/')}`;
}
function isIndexablePage(relative, html) {
  if(/(?:^|\/)404(?:\/|\.html$)/i.test(relative)) return false;
  if(!/<html\b/i.test(html) || !/<title\b/i.test(html)) return false;
  if(/<meta\b[^>]*name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(html)) return false;
  return true;
}
async function searchIndex() {
  const results=[];
  async function visit(folder) {
    for(const entry of await fs.readdir(folder,{withFileTypes:true})) {
      if(entry.name==='node_modules' || entry.name.startsWith('.')) continue;
      const name=path.join(folder,entry.name);
      if(entry.isDirectory()) await visit(name);
      else if(entry.name==='index.html') {
        const relative=path.relative(root,name).split(path.sep).join('/');
        const html=await fs.readFile(name,'utf8');
        const title=(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]||entry.name).replace(/<[^>]+>/g,'').trim();
        const body=html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').slice(0,30000);
        results.push({ title, body, url:'/'+relative, indexable:isIndexablePage(relative,html) });
      }
    }
  }
  await visit(root);
  return results;
}
const indexedPages=await searchIndex();
const indexedRoutes=new Set(indexedPages.map(page=>page.url));
const robotsTxt=`User-agent: *\nAllow: /\n\nSitemap: ${siteOrigin}/sitemap.xml\n`;
const sitemapUrls=indexedPages
  .filter(page=>page.indexable)
  .map(page=>canonicalUrlFor(page.url.slice(1)))
  .sort();
const sitemapXml=`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemapUrls.map(loc=>`  <url><loc>${escapeHtml(loc)}</loc></url>`).join('\n')}\n</urlset>\n`;
const searchLabels={
  fa:{ title:'جستجو', home:'خانه', results:'نتیجه', brand:'فیلفیل', dir:'rtl' },
  en:{ title:'Search', home:'Home', results:'results', brand:'Filfil', dir:'ltr' },
  ar:{ title:'بحث', home:'الرئيسية', results:'نتيجة', brand:'فيلفيل', dir:'rtl' },
  de:{ title:'Suche', home:'Startseite', results:'Ergebnisse', brand:'Filfil', dir:'ltr' }
};
function searchPage(query, locale='fa') {
  const q=query.trim().slice(0,100), terms=q.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const inLocale=p=>locale==='fa' ? !/^\/(?:en|ar|de)\//.test(p.url) : p.url.startsWith(`/${locale}/`);
  const found=terms.length ? indexedPages.filter(p=>inLocale(p)&&terms.every(t=>(p.title+' '+p.body).toLocaleLowerCase().includes(t))).slice(0,100) : [];
  const items=found.map(p=>`<li><a href="${encodeURI(p.url)}">${escapeHtml(p.title)}</a></li>`).join('');
  const text=searchLabels[locale], prefix=locale==='fa'?'':`/${locale}`;
  return `<!doctype html><html lang="${locale}" dir="${text.dir}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${text.title} | ${text.brand}</title><style>body{font:1.1rem sans-serif;max-width:800px;margin:3rem auto;padding:1rem}input{padding:.6rem;width:70%}button{padding:.6rem}li{margin:.7rem 0}</style><a href="${prefix}/">${text.home}</a><h1>${text.title}</h1><form action="${prefix}/search/" method="get"><input name="q" value="${escapeHtml(q)}" aria-label="${text.title}"><button>${text.title}</button></form><p>${found.length} ${text.results}</p><ul>${items}</ul></html>`;
}
async function serveFile(req,res,pathname) {
  let name;
  try { name=decodeURIComponent(pathname); } catch { return send(res,400,'Bad path'); }
  if(name.endsWith('/')) name+='index.html';
  const target=path.resolve(root,'.'+name);
  if(!target.startsWith(root+path.sep)) return send(res,403,'Forbidden');
  let stat;
  try { stat=await fs.stat(target); } catch { return send(res,404,'Not found'); }
  if(stat.isDirectory()) return send(res,301,'','text/plain; charset=utf-8',{location:pathname+'/'});
  if(!stat.isFile()) return send(res,404,'Not found');
  const type=mime[path.extname(target).toLowerCase()]||'application/octet-stream';
  if(type.startsWith('text/html')) {
    let html=await fs.readFile(target,'utf8');
    const relative=path.relative(root,target).split(path.sep).join('/');
    const canonicalPath=relative.endsWith('index.html') ? relative.slice(0,-10) : relative;
    const canonical=canonicalUrlFor(relative);
    html=html.replace(/(<link rel="canonical"\s+href=")[^"]*/i,(_,prefix)=>prefix+canonical);
    html=html.replace(/(name="viewport"\s+content="[^"]*?),?\s*maximum-scale=1/i,'$1');
    if (!/^(?:en|ar|de)\//.test(relative)) {
      const available=['en','ar','de'].filter(locale=>indexedRoutes.has(`/${locale}/${relative}`));
      if (available.length) {
        const alternate=[`<link rel="alternate" hreflang="fa" href="${canonical}">`,
          ...available.map(locale=>`<link rel="alternate" hreflang="${locale}" href="https://filfilworld.com/${locale}/${canonicalPath.split('/').map(encodeURIComponent).join('/')}">`)];
        html=html.replace(/<\/head>/i,alternate.join('\n')+'\n</head>');
      }
      html=html.replace(/(href=)(["'])https:\/\/(en|ar|de)\.filfilworld\.com\/\2/gi,
        (match,prefix,quote,locale)=>indexedRoutes.has(`/${locale}/${relative}`)
          ? `${prefix}${quote}/${locale}/${relative.split('/').map(encodeURIComponent).join('/')}${quote}` : match);
    }
    if (/^(?:en|de)\//.test(relative)) {
      html=html.replace(/<\/head>/i,'<link rel="stylesheet" href="/Content/css/ltr-layout.css">\n</head>');
    }
    if (target===path.join(root,'index.html')) html=await optimizeHome(html);
    html=html.replace(/<\/body>/i,'<script src="/mirror-app.js" defer></script></body>');
    return send(res,200,html,type,{'cache-control':'no-cache'});
  }
  const cacheControl=/\.(?:png|jpe?g|webp|gif|svg|ico|woff2?)$/i.test(target)
    ? 'public, max-age=604800' : 'public, max-age=86400';
  res.writeHead(200,{'content-type':type,'content-length':stat.size,'cache-control':cacheControl,'x-content-type-options':'nosniff'});
  if(req.method==='HEAD') return res.end();
  createReadStream(target).pipe(res);
}
const clientJs=await fs.readFile(new URL('./server-client.js',import.meta.url),'utf8');
const server=http.createServer(async (req,res)=>{
  try {
    const url=new URL(req.url,`http://${req.headers.host||'localhost'}`);
    const pathname=url.pathname;
    if(req.method==='GET' && pathname==='/mirror-app.js') return send(res,200,clientJs,'text/javascript; charset=utf-8');
    const searchLocale=pathname.match(/^\/(en|ar|de)\/search\/$/)?.[1];
    if(req.method==='GET' && (pathname==='/search/' || searchLocale))
      return send(res,200,searchPage(url.searchParams.get('q')||'',searchLocale||'fa'),'text/html; charset=utf-8');
    if((req.method==='GET'||req.method==='HEAD') && pathname==='/health')
      return send(res,200,req.method==='HEAD'?'':'ok','text/plain; charset=utf-8',{'content-length':2});
    if((req.method==='GET'||req.method==='HEAD') && pathname==='/robots.txt')
      return send(res,200,req.method==='HEAD'?'':robotsTxt,'text/plain; charset=utf-8',{'cache-control':'public, max-age=3600','content-length':Buffer.byteLength(robotsTxt)});
    if((req.method==='GET'||req.method==='HEAD') && pathname==='/sitemap.xml')
      return send(res,200,req.method==='HEAD'?'':sitemapXml,'application/xml; charset=utf-8',{'cache-control':'public, max-age=3600','content-length':Buffer.byteLength(sitemapXml)});
    if((req.method==='GET'||req.method==='HEAD') && pathname.endsWith('/index.html')) {
      const clean=pathname.slice(0,-10).replace(/^\/+/,'/');
      return send(res,301,'','text/plain; charset=utf-8',{location:clean+url.search});
    }
    if(req.method==='GET' && pathname==='/api/submissions') {
      const token=process.env.FILFIL_ADMIN_TOKEN;
      if(!token || req.headers.authorization!==`Bearer ${token}`) return clientError(res,401,'Unauthorized');
      const rows=db.prepare('SELECT id,kind,page,fields,attachment_name,attachment_type,created_at FROM submissions ORDER BY id DESC LIMIT 1000').all();
      return send(res,200,JSON.stringify(rows),'application/json; charset=utf-8',{'cache-control':'no-store'});
    }
    if(req.method==='GET' && /^\/api\/submissions\/\d+\/attachment$/.test(pathname)) {
      const token=process.env.FILFIL_ADMIN_TOKEN;
      if(!token || req.headers.authorization!==`Bearer ${token}`) return clientError(res,401,'Unauthorized');
      const id=Number(pathname.split('/')[3]);
      const row=db.prepare('SELECT attachment_name,attachment_type,attachment FROM submissions WHERE id=?').get(id);
      if(!row?.attachment) return send(res,404,'Not found');
      const filename=(row.attachment_name||'attachment').replace(/[\r\n"\\/]/g,'_');
      return send(res,200,row.attachment,row.attachment_type||'application/octet-stream',{
        'content-disposition':`attachment; filename="${filename}"`, 'cache-control':'no-store'
      });
    }
    if(req.method==='POST' && (kinds.has(pathname)||pathname==='/products/product-rate'||pathname==='/Search/Index')) {
      if(!sameOrigin(req)) return clientError(res,403,'Invalid origin');
      if(!rateLimit(req)) return clientError(res,429,'Please wait before submitting again');
      const form=await readForm(req,url);
      if(pathname==='/Search/Index') {
        let prefix='';
        try { prefix=req.headers.referer?.match(/^https?:\/\/[^/]+\/(en|ar|de)(?:\/|$)/)?.[1]||''; } catch { /* Persian default. */ }
        return send(res,303,'','text/plain; charset=utf-8',{location:`/${prefix ? prefix+'/' : ''}search/?q=`+encodeURIComponent(String(form.get('search')||''))});
      }
      if(String(form.get('website')||'')) return send(res,200,JSON.stringify({ok:true}),'application/json; charset=utf-8');
      if(pathname==='/products/product-rate') {
        const product=String(form.get('id')||'').slice(0,100), rating=Number(form.get('rate'));
        if(!product || !Number.isFinite(rating) || rating<0 || rating>5) return clientError(res,400,'Invalid rating');
        insertRating.run(product,rating);
        return send(res,200,JSON.stringify('success'),'application/json; charset=utf-8');
      }
      const kind=kinds.get(pathname), fields={}; let attachment=null;
      for(const [key,value] of form) {
        if(['__RequestVerificationToken','captcha','website'].includes(key)) continue;
        if(value instanceof File) { if(value.size) attachment=value; continue; }
        fields[key]=String(value).trim().slice(0,8000);
      }
      fields.PagePath=String(fields.PagePath||req.headers.referer||'').slice(0,1000);
      const required=kind==='contact'?['Name','Text']:kind==='product-comment'?['Name','CommentText']:kind==='career'?['FullName']:['NameStore','Name','Phone'];
      if(required.some(k=>!fields[k])) return clientError(res,400,'Please complete the required fields');
      if(attachment && attachment.size>5*1024*1024) return clientError(res,413,'Attachment exceeds 5 MB');
      const bytes=attachment?Buffer.from(await attachment.arrayBuffer()):null;
      insertSubmission.run(kind,fields.PagePath,JSON.stringify(fields),attachment?.name?.slice(0,255)||null,attachment?.type?.slice(0,100)||null,bytes);
      return send(res,200,JSON.stringify({ok:true,message:'پیام شما ثبت شد.'}),'application/json; charset=utf-8');
    }
    if(req.method==='POST' && pathname==='/Career/ShowDynamicFields') return send(res,200,'','text/html; charset=utf-8');
    if(req.method==='GET' && pathname==='/Career/GetCareerId') return send(res,200,'{}','application/json; charset=utf-8');
    if(req.method==='GET'||req.method==='HEAD') return serveFile(req,res,pathname);
    return send(res,404,'Not found');
  } catch(error) {
    console.error(error);
    return clientError(res,error.message==='Request exceeds 6 MB'?413:500,error.message==='Request exceeds 6 MB'?error.message:'Server error');
  }
});
server.listen(port,host,()=>console.log(`Filfil server: http://${host}:${port} (${indexedPages.length} indexed pages, ${sitemapUrls.length} sitemap URLs)`));
