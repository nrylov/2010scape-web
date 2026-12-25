import {contentExcerpt} from "./richtext";
import { DEVBLOG_ICONS, type Announcement } from "./store";
export const escape = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
export const date = (stamp: number) =>
  new Date(Number(stamp)).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
/** Minimal operator fallback when the separately supplied archive is unavailable. */
export function layout(title: string, content: string, _active = "Home") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} - 2010scape</title><link rel="stylesheet" href="/site-overrides.css"></head><body class="site-app-page archive-unavailable"><nav><a href="/">Home</a> · <a href="/news">News</a> · <a href="/play">Play</a> · <a href="/status">Status</a> · <a href="/admin">Administration</a></nav><main class="site-app-content">${content}</main></body></html>`;
}
const postPath = (row: Announcement) => `/${row.kind === 'devblog' ? 'devblog' : 'news'}/${escape(row.id)}`;
// The three small pictures the 2010 front page put beside news without a headline picture.
const smallIcon = (category: string) => ({ 'Website Updates': 'gallery', 'Customer Support': 'loot', 'Technical': 'loot' } as Record<string, string>)[category] ?? 'photo_booth';
export const shortDate = (stamp: number) => new Date(Number(stamp)).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).replaceAll(' ', '-');
/** Dynamic news bodies inserted inside the original homepage's news section. */
export function archiveNews(rows: Announcement[]) {
  const entries = rows.map(row => {
    const picture = row.image
      ? `<a class="newsImage" href="${postPath(row)}"><img src="${escape(row.image)}" alt="Read more"></a>`
      : `<a href="${postPath(row)}"><img src="/assets/site/img/news/icons/${smallIcon(row.category)}.jpg" alt="Read more"></a>`;
    return `<div class="sectionBody"><div class="recentNews"><div class="newsTitle"><h3>${escape(row.title)}</h3><span>${shortDate(row.published_at!)}</span></div>${picture}<p>${escape(row.summary || contentExcerpt(row.body, 240))} <a href="${postPath(row)}">Read more...</a></p></div></div>`;
  }).join("") || '<div class="sectionBody"><div class="recentNews"><div class="newsTitle"><h3>2010scape news</h3></div><p>No announcements have been published yet.</p></div></div>';
  return entries + '<div class="sectionBody news-archive-link"><a href="/news">Browse our news archive</a></div>';
}
/** The front page's Developers' Blog table. */
export function archiveDevblogs(rows: Announcement[]) {
  if (!rows.length) return '<p class="editorial-empty">No developer blogs have been posted yet.</p>';
  return `<table class="MoreNewsDevblog">${rows.map(row => `<tr><td><a href="${postPath(row)}">${escape(row.title)}</a></td><td class="AuthorMore">by&nbsp;<a href="/devblog?author=${encodeURIComponent(row.author)}">${escape(row.author)}</a></td><td class="Date">${shortDate(row.published_at!)}</td></tr>`).join('')}</table>`;
}
export function newsList(rows: Announcement[], limit?: number) {
  return (
    rows
      .slice(0, limit)
      .map(
        (row) =>
          `<article class="news-item"><time datetime="${new Date(Number(row.published_at)).toISOString()}">${date(row.published_at!)}</time><h3><a href="/${row.kind==='devblog'?'devblog':'news'}/${escape(row.id)}">${escape(row.title)}</a></h3><p>${escape(row.summary || contentExcerpt(row.body, 220))}</p><a class="read-more" href="/${row.kind==='devblog'?'devblog':'news'}/${escape(row.id)}">Read more ›</a></article>`,
      )
      .join("") ||
    '<div class="empty"><h3>A new chapter is beginning</h3><p>There are no published announcements yet. Check back here for development news and community updates.</p></div>'
  );
}
const ICON_NAMES: Record<string, string> = { dev: 'Development', design: 'Design', graphics: 'Graphics', audio: 'Audio', qa: 'Quality assurance', qna: 'Questions and answers', edit: 'Writing', manage: 'Management', technical: 'Technical' };
export const field = (csrf: string) =>
  `<input type="hidden" name="csrf" value="${escape(csrf)}">`;
export function editor(csrf: string, row?: Announcement, error = "", submitted?: Partial<Announcement>) {
  const editing = !!row;
  if (submitted) row = {...row, ...submitted} as Announcement;
  const option = (value:string, current:string|undefined, label=value) => `<option value="${escape(value)}"${value===current?' selected':''}>${escape(label)}</option>`;
  return `<section class="panel"><h1>${editing ? "Edit post" : "Create post"}</h1>${error ? `<p role="alert" class="error">${escape(error)}</p>` : ""}<form class="editorial-editor" method="post" action="/admin/announcements${editing ? "/" + escape(row?.id) : ""}">${field(csrf)}
<label>Post type<select name="kind">${option('news',row?.kind??'news','News announcement')}${option('devblog',row?.kind,'Developer blog')}</select></label>
<label>Title<input name="title" maxlength="160" required value="${escape(row?.title)}"></label>
<label>Author<input name="author" maxlength="80" value="${escape(row?.author??'2010scape team')}"></label>
<label>Category (news)<select name="category">${['Game Updates','Website Updates','Customer Support','Technical','Behind the Scenes', ...(row?.category === 'Community' ? ['Community'] : [])].map(value=>option(value,row?.category??'Game Updates')).join('')}</select></label>
<label>Headline picture (news front page, optional)<input name="image" maxlength="500" value="${escape(row?.image)}" placeholder="Upload a picture, or paste an https:// address"></label>
<label class="upload">Upload headline picture<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" data-upload="image"></label>
<label>Picture beside the post (developer blog)<select name="icon">${DEVBLOG_ICONS.map(value=>option(value,row?.icon??'dev',ICON_NAMES[value])).join('')}</select></label>
<label>Project (developer blog)<input name="project" maxlength="100" value="${escape(row?.project??'Development')}"></label>
<label>Tags (developer blog, separated by commas)<input name="tags" maxlength="300" value="${escape(row?.tags)}"></label>
<label>List summary (optional)<textarea name="summary" rows="2" maxlength="500">${escape(row?.summary)}</textarea></label>
<label>Formatting<select name="format">${option('markdown',row?.format??'markdown','Rich formatting (Markdown)')}${option('plain',row?.format,'Plain text')}</select></label>
<div class="editor-toolbar" role="toolbar" aria-label="Formatting"><button type="button" data-format="bold">Bold</button><button type="button" data-format="italic">Italic</button><button type="button" data-format="heading">Heading</button><button type="button" data-format="link">Link</button><button type="button" data-format="image">Picture</button><button type="button" data-format="list">List</button><button type="button" data-preview>Preview</button></div>
<label>Body<textarea id="post-body" name="body" rows="16" maxlength="30000" required>${escape(row?.body)}</textarea></label>
<p class="hint">Use **bold**, *italic*, ## headings, [links](https://example.com), and ![picture description](https://example.com/image.png). Pictures can also use local /assets/ URLs. HTML is displayed as text.</p>
<label class="upload">Upload a picture into the body<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" data-upload="body"></label><p class="upload-status" role="status"></p>
<div class="editor-preview editorial-body" aria-live="polite" hidden></div>
<label>Publication<select name="state">${option('draft',row?.state??'draft','Draft — private')}${option('published',row?.state,'Published — public')}</select></label><button type="submit">Save post</button> <a href="/admin">Cancel</a></form>${editing ? `<p><a href="/admin/announcements/${escape(row!.id)}/preview" target="_blank" rel="noopener">Preview the saved post as it will look on the site</a></p><form method="post" action="/admin/announcements/${escape(row!.id)}/delete">${field(csrf)}<label class="confirm"><input type="checkbox" name="confirm" value="yes" required> Delete this post permanently</label><button type="submit">Delete post</button></form>` : ''}<script src="/editor.js" defer></script></section>`;
}
