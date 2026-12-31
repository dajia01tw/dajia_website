'use strict';

/*
 * 大佳稅務記帳士事務所｜官網文章索引與檢核工具 V1.0
 * 放在與 build.js、package.json 同一層，執行：
 *   node export-article-index.js
 *   node export-article-index.js --strict  （有錯誤時回傳非零退出碼）
 * 使用既有 gray-matter 及 marked；不執行 build.js、不修改文章及 dist。
 */
const fs = require('node:fs');
const path = require('node:path');

const VERSION = '1.0.0';
const ROOT = __dirname;
const SITE_URL = 'https://www.dajia01.com.tw';
const SITE_HOSTS = new Set(['www.dajia01.com.tw', 'dajia01.com.tw', 'dajia-website.vercel.app']);
const AUTHOR = '大佳稅務記帳士事務所';
const PER_PAGE = 10; // 與目前 build.js 相同
const CATEGORIES = {
  'tax-news': '稅務新聞',
  'firm-news': '本所公告',
  'company-reg': '公司設立/變更登記',
  accounting: '帳務處理',
  'tax-consult': '稅務申報與諮詢',
  'labor-ins': '勞健保專區',
  'licensed-business': '特許行業登記',
  'foreign-invest': '外國人投資',
  'addr-rental': '登記地址租借/虛擬辦公室'
};
const FIXED_PAGES = [
  'index', 'about', 'links', 'contact', 'tool_invoice',
  'tool_rent', 'tool_withholding', '404'
];
const RESERVED_NUMBERS = {
  // 如果另有尚未發布、也還沒有圖片的文章，可自行填入預留號碼。
  // 'company-reg': [28, 29],
};
const OUTPUTS = [
  'article-index.json', 'article-index.csv',
  'article-check-report.txt', 'article-next-number.json'
];
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const pad = n => String(n).padStart(3, '0');
const unique = arr => [...new Set(arr)];
const cleanText = value => typeof value === 'string' ? value.trim() : '';
const fileUrl = name => SITE_URL + '/' + encodeURIComponent(name);
const compare = (a, b) => a.localeCompare(b, 'en', { numeric: true });
const json = value => JSON.stringify(value, null, 2) + '\n';
const localFileSet = dir => {
  const absolute = path.join(ROOT, dir);
  if (!fs.existsSync(absolute)) return new Set();
  return new Set(fs.readdirSync(absolute, { withFileTypes: true })
    .filter(d => d.isFile()).map(d => d.name));
};

// 檔名與流水號分開處理：舊 28 與新 028 是同一流水號。
// 超過 999 時保留實際數字並報告，避免回頭重用流水號。
function identify(name, isImage = false) {
  const lower = name.toLowerCase();
  const categorySlug = Object.keys(CATEGORIES).find(c => lower.startsWith(c + '-'));
  if (!categorySlug) return null;
  const rest = name.slice(categorySlug.length + 1);
  const m = isImage ? /^(\d+)(?=-|\.|$)/.exec(rest)
    : /^(\d+)(?:-(.*))?\.md$/i.exec(rest);
  if (!m) return null;
  const number = Number(m[1]);
  if (!Number.isSafeInteger(number) || number < 1) return null;
  const naming = name.startsWith(categorySlug + '-') && !isImage
    ? (m[1].length === 2 && m[2] === undefined && name.endsWith('.md') ? 'legacy'
      : m[1].length === 3 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(m[2] || '') &&
        name.endsWith('.md') ? 'current' : 'nonstandard')
    : 'nonstandard';
  return { categorySlug, number, articleId: categorySlug + '-' + pad(number), naming };
}

// 確認日期，不把無效日期偷偷改成 1970-01-01。
function normalizedDate(value, source) {
  // gray-matter 的 YAML 解析器可能將 2026-02-30 自動進位；
  // 對常用的 YYYY-MM-DD 單行寫法保留原始值進行檢核。
  const line = /^date:\s*["']?(\d{4}-\d{2}-\d{2})["']?\s*(?:#.*)?$/m.exec(source);
  const date = line ? line[1] : value instanceof Date
    ? (Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10))
    : typeof value === 'string' ? value.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(date + 'T00:00:00Z');
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
  return date;
}

// Markdown 經 marked 轉 HTML 後，擷取一般 HTML 連結、圖片與標題。
// 支援 Markdown inline / reference-style、常見原生 HTML 標籤。
function decodeEntities(str) {
  const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  return str.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (all, s) => {
    if (!s.startsWith('#')) return named[s.toLowerCase()] ?? all;
    const n = s[1].toLowerCase() === 'x' ? parseInt(s.slice(2), 16) : Number(s.slice(1));
    return n >= 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
      ? String.fromCodePoint(n) : all;
  });
}
function plainText(html) {
  return decodeEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}
function extractAttr(tag, name) {
  // 逐一讀取完整屬性，避免將 alt/title 文字中的 href= 或 src= 誤認為屬性。
  const attributes = tag.replace(/^<[^\s>]+/, '');
  const pattern = /([^\s=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const m of attributes.matchAll(pattern)) {
    if (m[1].toLowerCase() === name.toLowerCase()) {
      return decodeEntities(m[2] ?? m[3] ?? m[4] ?? '').trim();
    }
  }
  return null;
}
function extractContent(html) {
  // 移除註解、script、style，避免將其內部文字誤當連結。
  const sanitized = html.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const tags = sanitized.match(/<(?:a|img)(?=\s|>)(?:"[^"]*"|'[^']*'|[^'">])*>/gi) || [];
  const links = [], images = [], imageDetails = [];
  for (const tag of tags) {
    if (/^<a(?=\s|>)/i.test(tag)) {
      const href = extractAttr(tag, 'href');
      if (href !== null) links.push(href);
    } else {
      const src = extractAttr(tag, 'src');
      if (src !== null) {
        images.push(src);
        imageDetails.push({ src, alt: extractAttr(tag, 'alt') || '' });
      }
    }
  }
  const headings = [...sanitized.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)]
    .map(m => ({ level: Number(m[1]), text: plainText(m[2]) }));
  const plain = plainText(sanitized);
  const characterCount = [...plain.replace(/\s/g, '')].length;
  // 網站現行閱讀時間公式：移除 HTML 標籤後，以 JS 字串長度 / 250。
  const estimatedReadingMinutes = Math.max(1, Math.ceil(html.replace(/<[^>]*>/g, '').length / 250));
  return { links: unique(links), images: unique(images), imageDetails, headings,
    characterCount, estimatedReadingMinutes };
}

function resolveLink(value, pageName) {
  if (!value || value.startsWith('#')) return { kind: 'anchor' };
  if (/^(mailto:|tel:|sms:|data:|blob:)/i.test(value)) return { kind: 'other' };
  let url;
  try { url = new URL(value, fileUrl(pageName)); }
  catch { return { kind: 'invalid' }; }
  if (!['http:', 'https:'].includes(url.protocol)) return { kind: 'other' };
  if (!SITE_HOSTS.has(url.hostname.toLowerCase()) || url.port) return { kind: 'external' };
  let target;
  try { target = decodeURIComponent(url.pathname).replace(/^\/+/, ''); }
  catch { return { kind: 'invalid' }; }
  return { kind: 'internal', target: target || 'index.html' };
}

// CSV 用 UTF-8 BOM 及 CRLF，Excel 可直接開啟；文字型公式前置防護。
function csvCell(value) {
  let s = Array.isArray(value) ? value.map(x => typeof x === 'object' ? JSON.stringify(x) : x).join('；')
    : value == null ? '' : String(value);
  if (/^[\s\uFEFF]*[=+\-@]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}
function writeOutputs(contents) {
  // 先完成全部輸出資料、寫暫存檔，再逐一替換索引；避免掃描中途覆寫。
  const temps = [];
  try {
    for (const name of OUTPUTS) {
      const target = path.join(ROOT, name);
      const temp = target + '.tmp-' + process.pid;
      fs.writeFileSync(temp, contents[name], { encoding: 'utf8', flag: 'wx' });
      temps.push([temp, target]);
    }
    for (const [temp, target] of temps) fs.renameSync(temp, target);
  } finally {
    for (const [temp] of temps) if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.log('使用：node export-article-index.js [--strict]\n輸出四個索引及檢核檔案至專案根目錄。');
    return;
  }
  if (args.some(a => a !== '--strict')) throw new Error('不支援的參數，請使用 --help。');
  let matter, marked;
  try {
    matter = require('gray-matter');
    const mod = require('marked');
    marked = mod.marked || mod;
    if (typeof marked.parse !== 'function') throw new Error('marked.parse 不存在');
  } catch (err) {
    throw new Error('無法載入現有套件 gray-matter / marked。請確認本程式與 build.js 同層，並已執行 npm install。\n' + err.message);
  }
  if (!fs.existsSync(path.join(ROOT, 'articles')) || !fs.statSync(path.join(ROOT, 'articles')).isDirectory()) {
    throw new Error('找不到 articles 資料夾。請確認程式放在網站專案根目錄；未覆寫索引。');
  }

  const issues = [], records = [], skippedFiles = [];
  const add = (level, code, file, message) => issues.push({ level, code, file, message });
  const files = [...localFileSet('articles')].filter(n => /\.md$/i.test(n)).sort(compare);
  if (files.length === 0) throw new Error('articles 資料夾沒有 MD 檔案；未覆寫既有索引。');
  const images = localFileSet('images');
  const attachments = localFileSet('files');
  const templates = localFileSet('templates');
  const identities = new Map(), fileIds = new Map();
  const used = Object.fromEntries(Object.keys(CATEGORIES).map(c => [c, new Set()]));
  const imageNumbers = Object.fromEntries(Object.keys(CATEGORIES).map(c => [c, new Set()]));
  if (!fs.existsSync(path.join(ROOT, 'images'))) {
    add('WARNING', 'IMAGES_DIR_MISSING', 'images/', '找不到 images 資料夾，圖片檢核可能不完整。');
  }

  // 先掃描所有檔名；即使 YAML 有錯，也不要重用既有編號。
  for (const file of files) {
    if (!file.endsWith('.md')) {
      add('ERROR', 'EXTENSION', file, '副檔名須為小寫 .md，現有 build.js 不會讀取此檔。');
    }
    const id = identify(file);
    fileIds.set(file, id);
    if (!id) {
      add('WARNING', 'FILENAME', file, '不符合已知分類及正整數流水號，請人工確認。');
    } else {
      used[id.categorySlug].add(id.number);
      if (id.naming === 'nonstandard') add('WARNING', 'FILENAME', file, '非既有兩碼或新式三碼＋英文主題命名；未自動改名。');
      if (!identities.has(id.articleId)) identities.set(id.articleId, []);
      identities.get(id.articleId).push(file);
    }
  }
  for (const [id, names] of identities) if (names.length > 1) {
    add('ERROR', 'DUPLICATE_ID', id, '重複流水號：' + names.join('、'));
  }
  // 在大小寫不敏感的系統仍須避免發佈後網址互相混淆。
  const seenFileNames = new Map();
  for (const file of files) {
    const key = file.toLowerCase();
    if (seenFileNames.has(key)) add('ERROR', 'DUPLICATE_FILENAME', file, '與 ' + seenFileNames.get(key) + ' 僅大小寫不同。');
    else seenFileNames.set(key, file);
  }

  for (const name of images) {
    const id = identify(name, true);
    if (id) imageNumbers[id.categorySlug].add(id.number);
    if (/\.(jpg|jpeg|png|webp|gif|svg)\.(jpg|jpeg|png|webp|gif|svg)$/i.test(name)) {
      add('WARNING', 'DOUBLE_EXTENSION', 'images/' + name, '疑似重複圖片副檔名，請確認引用是否一致。');
    }
  }

  for (const file of files) {
    let parsed, front, body, extracted;
    try {
      if (!file.endsWith('.md')) throw new Error('build.js 不讀取大寫副檔名；已保留其編號。');
      const input = fs.readFileSync(path.join(ROOT, 'articles', file), 'utf8').replace(/^\uFEFF/, '');
      // 僅接受現有普通 YAML delimiters，不執行自訂 front matter 語言。
      if (!/^---[ \t]*\r?\n/.test(input) ||
          !/^---[ \t]*\r?$/m.test(input.replace(/^---[ \t]*\r?\n/, ''))) {
        throw new Error('缺少完整 YAML Front Matter 起訖 ---。');
      }
      parsed = matter(input, { language: 'yaml' });
      front = parsed.data;
      if (!front || typeof front !== 'object' || Array.isArray(front)) throw new Error('YAML 應為欄位物件。');
      body = parsed.content;
    } catch (err) {
      add('ERROR', 'YAML_OR_READ', file, err.message);
      skippedFiles.push({ fileName: file, reason: '無法讀取或解析 YAML' });
      continue;
    }
    const categorySlug = cleanText(front.categorySlug);
    if (!own(CATEGORIES, categorySlug) || front.categorySlug !== categorySlug) {
      add('ERROR', 'CATEGORY', file, 'categorySlug 缺漏、不正確或不是網站既有分類。');
      skippedFiles.push({ fileName: file, reason: 'categorySlug 不正確，build.js 將跳過' });
      continue;
    }
    const id = fileIds.get(file);
    if (id && id.categorySlug !== categorySlug) {
      // 同時保留 Front Matter 分類中的號碼，避免人工更正時重用。
      used[categorySlug].add(id.number);
      add('ERROR', 'CATEGORY_MISMATCH', file, '檔名前綴為 ' + id.categorySlug + '，YAML 為 ' + categorySlug + '。');
    }
    const title = cleanText(front.title);
    const description = cleanText(front.description);
    const date = normalizedDate(front.date, parsed.matter || '');
    if (!title) add('ERROR', 'TITLE', file, '缺少非空白 title 字串。');
    if (!description) add('WARNING', 'DESCRIPTION', file, '缺少非空白 description 字串。');
    if (!date) add('ERROR', 'DATE', file, 'date 缺漏或非有效 YYYY-MM-DD 日期。');
    const tagsValid = Array.isArray(front.tags) && front.tags.every(t => typeof t === 'string' && t.trim());
    const tags = tagsValid ? unique(front.tags.map(t => t.trim())) : [];
    if (!tagsValid || !tags.length) add('WARNING', 'TAGS', file, 'tags 缺漏、為空，或不是非空字串陣列。');
    const author = cleanText(front.author) || AUTHOR;
    if (!cleanText(front.author)) add('INFO', 'AUTHOR', file, 'author 未有效填寫，索引採事務所預設值。');
    const categoryRaw = cleanText(front.category) || null;
    if (!categoryRaw) add('INFO', 'CATEGORY_LABEL', file, 'category 中文名稱未填；網站以 categorySlug 決定名稱。');
    const pinnedValid = front.pinned === undefined ||
      (Number.isInteger(front.pinned) && front.pinned >= 1 && front.pinned <= 999);
    if (!pinnedValid) add('WARNING', 'PINNED', file, 'pinned 建議使用 1～998 的整數，999 或省略表示不置頂。');
    const pinOrder = pinnedValid && front.pinned !== undefined && front.pinned < 999 ? front.pinned : null;
    if (!body.trim()) add('WARNING', 'EMPTY_BODY', file, '正文為空。');
    try {
      const html = marked.parse(body);
      extracted = extractContent(html);
    } catch (err) {
      add('ERROR', 'MARKDOWN', file, 'Markdown 轉換失敗：' + err.message);
      skippedFiles.push({ fileName: file, reason: 'Markdown 轉換失敗' });
      continue;
    }
    if (extracted.headings.some(h => h.level === 1)) {
      add('WARNING', 'BODY_H1', file, '正文有 H1；建議讓文章版型提供主標題，正文由 H2 開始。');
    }
    const pageName = file.replace('.md', '.html'); // 與原 build.js 相同
    const internalLinks = [], externalLinks = [];
    for (const href of extracted.links) {
      const kind = resolveLink(href, pageName).kind;
      if (kind === 'internal') internalLinks.push(href);
      else if (kind === 'external') externalLinks.push(href);
      else if (kind === 'invalid' || !href) add('WARNING', 'LINK_FORMAT', file, '無法解析或空白連結：' + href);
    }
    records.push({
      fileName: file, articleId: id?.articleId || null, number: id?.number || null,
      filenameConvention: id?.naming || 'nonstandard', categorySlug,
      category: CATEGORIES[categorySlug], categoryRaw, title, description, tags, date,
      author, pinned: pinOrder, isPinned: pinOrder !== null, url: fileUrl(pageName),
      characterCount: extracted.characterCount, estimatedReadingMinutes: extracted.estimatedReadingMinutes,
      headings: extracted.headings, internalLinks, externalLinks,
      images: extracted.images, imageDetails: extracted.imageDetails
    });
  }

  // 依本次來源文章及已知版型推算 build.js 將生成的檔案，不用過時 dist 判定。
  const expectedPages = new Set(['news.html', 'services.html']);
  for (const slug of FIXED_PAGES) {
    if (templates.has('page_' + slug + '.html')) expectedPages.add(slug + '.html');
  }
  for (const a of records) {
    expectedPages.add(decodeURIComponent(new URL(a.url).pathname.slice(1)));
  }
  for (const slug of Object.keys(CATEGORIES)) {
    const n = records.filter(a => a.categorySlug === slug).length;
    for (let p = 1; p <= Math.ceil(n / PER_PAGE); p++) {
      expectedPages.add(p === 1 ? slug + '.html' : slug + '-page' + p + '.html');
    }
  }
  const expectedAssets = new Set(['sitemap.xml', 'robots.txt', ...[...images].map(n => 'images/' + n),
    ...[...attachments].map(n => 'files/' + n)]);
  const caseSuggestion = (target, set) => [...set].find(n => n.toLowerCase() === target.toLowerCase());
  const checkReference = (value, a, image = false) => {
    const pageName = decodeURIComponent(new URL(a.url).pathname.slice(1));
    const result = resolveLink(value, pageName);
    if (result.kind === 'invalid' || (image && !value)) {
      add('WARNING', 'REFERENCE_FORMAT', a.fileName, '連結或圖片路徑無法解析：' + value);
      return;
    }
    if (result.kind !== 'internal') return; // 外部網址不連網檢驗。
    const target = result.target;
    if (image && !/^images\//.test(target) && !/^files\//.test(target)) {
      add('WARNING', 'IMAGE_PATH', a.fileName, '圖片不在 build.js 複製的 images/ 或 files/：' + value);
    }
    const set = /\.(html?)$/i.test(target) && !image ? expectedPages : expectedAssets;
    if (!set.has(target)) {
      const suggestion = caseSuggestion(target, set);
      const expectedKnownStatic = !image && FIXED_PAGES.some(slug => slug + '.html' === target);
      const knownPageOrAsset = /\.html?$/i.test(target) || /^(images|files)\//i.test(target);
      add(suggestion || knownPageOrAsset ? 'ERROR' : 'WARNING',
        suggestion ? 'CASE_MISMATCH' : image ? 'MISSING_IMAGE' : 'MISSING_INTERNAL_LINK',
        a.fileName, value + (suggestion ? '（正確大小寫可能為 ' + suggestion + '）'
          : expectedKnownStatic ? '（缺少相應固定頁面版型）'
          : '（目前來源無對應項目；若為主機轉址或其他靜態資源，請人工確認）'));
    }
    if (!image && target === pageName && !value.includes('#')) {
      add('INFO', 'SELF_LINK', a.fileName, '正文連回自身文章：' + value + '；視需要保留或移除。');
    }
  };
  const byTitle = new Map();
  for (const a of records) {
    if (a.title) {
      const key = a.title.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
      if (!byTitle.has(key)) byTitle.set(key, []);
      byTitle.get(key).push(a.fileName);
    }
    for (const href of a.internalLinks) checkReference(href, a);
    for (const src of a.images) checkReference(src, a, true);
    for (const img of a.imageDetails) if (!img.alt) {
      add('INFO', 'IMAGE_ALT', a.fileName, '圖片沒有 ALT 文字：' + img.src);
    }
  }
  for (const names of byTitle.values()) if (names.length > 1) {
    for (const name of names) add('WARNING', 'DUPLICATE_TITLE', name, '標題完全相同或僅空白不同：' + names.join('、'));
  }

  // 同時提供「僅看文章」與「保守避開圖片及人工預留編號」兩種結果。
  // 不回補舊號，不因圖片孤立就刪檔或認定該文章存在。
  const nextNumbers = {};
  for (const [slug, name] of Object.entries(CATEGORIES)) {
    const articleNums = [...used[slug]].sort((a, b) => a - b);
    const maxArticle = Math.max(0, ...articleNums);
    const orphanImageNumbers = [...imageNumbers[slug]].filter(n => !used[slug].has(n)).sort((a, b) => a - b);
    const manual = unique((RESERVED_NUMBERS[slug] || []).filter(n => Number.isSafeInteger(n) && n > 0)).sort((a, b) => a - b);
    const nextAfterArticles = maxArticle + 1;
    const nextRecommended = Math.max(maxArticle, ...orphanImageNumbers, ...manual) + 1;
    nextNumbers[slug] = {
      category: name, indexedArticleCount: records.filter(a => a.categorySlug === slug).length,
      maxExistingNumber: maxArticle, nextAfterArticles, orphanImageNumbers, manuallyReservedNumbers: manual,
      nextRecommended, nextPrefix: nextRecommended <= 999 ? slug + '-' + pad(nextRecommended) + '-' : null
    };
    if (orphanImageNumbers.length) add('INFO', 'POSSIBLE_RESERVED_NUMBER', slug,
      '有圖片使用尚無對應 MD 的號碼：' + orphanImageNumbers.map(pad).join('、') + '。保守建議避開；若非預留可人工確認。');
    if (nextRecommended > 999) add('WARNING', 'NUMBER_OVERFLOW', slug, '建議流水號超過 999，須先確認新的命名規範。');
    for (const n of manual) if (used[slug].has(n)) add('INFO', 'RESERVATION_USED', slug, '人工預留號碼已存在文章：' + pad(n));
  }

  records.sort((a, b) => compare(a.categorySlug, b.categorySlug)
    || (a.number ?? Infinity) - (b.number ?? Infinity) || compare(a.fileName, b.fileName));
  const rank = { ERROR: 0, WARNING: 1, INFO: 2 };
  issues.sort((a, b) => rank[a.level] - rank[b.level] || compare(a.file, b.file) || compare(a.code, b.code));
  const generatedAt = new Date().toISOString();
  const summary = {
    scannedMdCount: files.length, indexedCount: records.length, skippedCount: skippedFiles.length,
    imageFileCount: images.size,
    errorCount: issues.filter(i => i.level === 'ERROR').length,
    warningCount: issues.filter(i => i.level === 'WARNING').length,
    infoCount: issues.filter(i => i.level === 'INFO').length
  };
  const recordIssues = new Map();
  for (const i of issues) {
    if (!recordIssues.has(i.file)) recordIssues.set(i.file, []);
    recordIssues.get(i.file).push(i);
  }
  for (const a of records) {
    const relevant = [...(recordIssues.get(a.fileName) || []), ...(recordIssues.get(a.articleId) || [])];
    a.checkStatus = relevant.some(i => i.level === 'ERROR') ? 'ERROR'
      : relevant.some(i => i.level === 'WARNING') ? 'WARNING' : 'OK';
  }

  const index = {
    schemaVersion: 1, toolVersion: VERSION, generatedAt, siteUrl: SITE_URL,
    description: '本機 articles/ 來源索引；網址為預期 build.js 輸出，非已上線驗證。勿將索引當作完整文章或法規查證。',
    characterCountMethod: '正文經 marked 轉 HTML，移除標籤、註解及 script/style，解碼常見實體後統計非空白 Unicode 字元（含標點及數字）。',
    summary, categories: CATEGORIES, nextNumbers, skippedFiles, articles: records
  };
  const columns = [
    ['檔名','fileName'], ['文章編號','articleId'], ['分類代碼','categorySlug'],
    ['網站分類','category'], ['原始分類名稱','categoryRaw'], ['標題','title'],
    ['摘要','description'], ['關鍵字','tags'], ['日期','date'], ['作者','author'],
    ['置頂順序','pinned'], ['預期網址','url'], ['正文字元數','characterCount'],
    ['預估閱讀分鐘','estimatedReadingMinutes'], ['段落標題','headings'],
    ['站內連結','internalLinks'], ['站外連結','externalLinks'], ['圖片','images'],
    ['命名方式','filenameConvention'], ['檢核狀態','checkStatus']
  ];
  const csv = '\uFEFF' + [columns.map(c => csvCell(c[0])).join(','),
    ...records.map(a => columns.map(c => csvCell(c[1] === 'headings'
      ? a.headings.map(h => 'H' + h.level + ' ' + h.text) : a[c[1]])).join(','))].join('\r\n') + '\r\n';
  const report = [
    '大佳稅務記帳士事務所｜官網文章檢核報告 V' + VERSION,
    '產生時間（UTC）：' + generatedAt,
    '注意：本工具不修改網站、文章或圖片；不檢查外部網站可用性、網頁錨點、轉址、法規時效或搜尋排名。',
    '掃描 ' + summary.scannedMdCount + ' 篇；索引 ' + summary.indexedCount + ' 篇；略過 ' + summary.skippedCount + ' 篇；圖片 ' + summary.imageFileCount + ' 個。',
    '錯誤 ' + summary.errorCount + ' 項、警告 ' + summary.warningCount + ' 項、提醒 ' + summary.infoCount + ' 項。',
    '', '=== 建議下一個流水號（保守避開可能預留的圖片編號） ===',
    ...Object.entries(nextNumbers).map(([slug, n]) => slug + '：' + (n.nextPrefix || '超過三碼，需確認') +
      '（僅文章：' + pad(n.nextAfterArticles) + '；已索引 ' + n.indexedArticleCount + ' 篇）'),
    '', '=== 檢核明細 ===',
    ...(issues.length ? issues.map(i => '[' + i.level + ' / ' + i.code + '] ' + i.file + '\n  ' + i.message.replace(/\r?\n/g, '\n  '))
      : ['沒有發現檢核項目。']),
    '', 'ERROR：優先處理；WARNING：建議確認；INFO：供管理參考。'
  ].join('\r\n') + '\r\n';
  writeOutputs({
    'article-index.json': json(index),
    'article-index.csv': csv,
    'article-check-report.txt': report,
    'article-next-number.json': json({ schemaVersion: 1, toolVersion: VERSION, generatedAt, summary, categories: nextNumbers,
      note: 'nextRecommended 為建議值，並非鎖定或預約；正式命名前應確認最新來源及未存入 articles 的草稿。' })
  });
  console.log('文章索引建立完成：' + summary.indexedCount + '/' + summary.scannedMdCount + ' 篇；略過 ' + summary.skippedCount + ' 篇。');
  console.log('檢核：' + summary.errorCount + ' 錯誤、' + summary.warningCount + ' 警告、' + summary.infoCount + ' 提醒。');
  for (const name of OUTPUTS) console.log('  ' + name);
  console.log('請先查看 article-check-report.txt；索引檔為本機管理用途，不需上傳虛擬主機。');
  if (args.includes('--strict') && summary.errorCount > 0) process.exitCode = 1;
}
try { main(); }
catch (err) {
  console.error('索引未能完成：' + err.message);
  process.exitCode = 1;
}
