// Lee publicaciones de Reddit y X tal como están cargadas en la pestaña: con tu sesión y sin pedir nada a esos servidores.
(function (root) {
  const clean = (value) => String(value || "").replace(/ /g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const absolute = (href) => { try { return href ? new URL(href, location.origin).href : ""; } catch { return ""; } };
  const httpUrl = (value) => (/^https?:\/\//.test(value || "") ? value : "");

  // ---------- Reddit (diseño actual, con elementos shreddit-*) ----------
  function redditPost(documentRef) {
    const post = documentRef.querySelector("shreddit-post");
    if (!post) return null;
    const body = post.querySelector('[slot="text-body"]');
    const image = post.querySelector('img[src*="preview.redd.it"], img[src*="i.redd.it"]');
    const subreddit = post.getAttribute("subreddit-prefixed-name") || "";
    const author = post.getAttribute("author") || "";
    return {
      id: (post.getAttribute("id") || "").replace(/^t3_/, ""),
      title: clean(post.getAttribute("post-title") || documentRef.title),
      author,
      subreddit,
      url: absolute(post.getAttribute("permalink")) || location.href,
      publishedAt: post.getAttribute("created-timestamp") || "",
      text: clean(body?.innerText || ""),
      imageUrl: httpUrl(image?.currentSrc || image?.src || ""),
    };
  }

  function redditCommentText(comment) {
    const body = comment.querySelector(':scope > [slot="comment"]') || comment.querySelector('[slot="comment"]');
    return clean(body?.innerText || "");
  }

  function redditCommentItem(comment) {
    const author = comment.getAttribute("author") || "";
    return {
      externalId: (comment.getAttribute("thingid") || "").replace(/^t1_/, ""),
      url: absolute(comment.getAttribute("permalink")),
      authorName: author ? `u/${author}` : "usuario eliminado",
      authorHandle: author,
      text: redditCommentText(comment),
      publishedAt: comment.querySelector("time")?.getAttribute("datetime") || comment.getAttribute("created") || "",
      depth: Number(comment.getAttribute("depth") || 0),
    };
  }

  function readRedditThread(documentRef) {
    const post = redditPost(documentRef);
    if (!post) return null;
    const first = { externalId: post.id, url: post.url, authorName: post.author ? `u/${post.author}` : "", authorHandle: post.author, text: [post.title, post.text].filter(Boolean).join("\n\n"), publishedAt: post.publishedAt, previewUrl: post.imageUrl, depth: 0 };
    const comments = [...documentRef.querySelectorAll("shreddit-comment")].map(redditCommentItem).filter((item) => item.text);
    return {
      kind: "reddit-thread",
      url: post.url,
      title: post.title,
      channel: [post.author && `u/${post.author}`, post.subreddit].filter(Boolean).join(" · "),
      description: post.text.slice(0, 2_000) || comments[0]?.text.slice(0, 600) || "",
      imageUrl: post.imageUrl,
      publishedAt: post.publishedAt,
      items: [first, ...comments].slice(0, 400),
    };
  }

  function readRedditComment(comment, documentRef) {
    const post = redditPost(documentRef);
    const item = redditCommentItem(comment);
    if (!item.text) return null;
    // Las respuestas directas viajan con el comentario para no perder el contexto de la conversación.
    const replies = [...comment.querySelectorAll(":scope > shreddit-comment")].map(redditCommentItem).filter((reply) => reply.text).slice(0, 20);
    const firstLine = item.text.split("\n").find(Boolean) || item.text;
    return {
      kind: "reddit-comment",
      url: item.url || location.href,
      title: firstLine.length > 110 ? `${firstLine.slice(0, 107).trim()}…` : firstLine,
      channel: post?.subreddit || "",
      description: item.text.slice(0, 2_000),
      imageUrl: "",
      publishedAt: item.publishedAt,
      parentTitle: post?.title || documentRef.title,
      parentUrl: post?.url || location.href,
      items: [item, ...replies],
    };
  }

  // ---------- X ----------
  // X cambia su HTML seguido: antes marcaba todo con data-testid; la versión nueva (2026) ya no.
  // Se buscan las dos formas: un tweet es un <article> con la fila de acciones y un enlace /status/.
  const TWEET_LINK = /^\/[A-Za-z0-9_]+\/status\/\d+$/;
  // Texto de la hora del post: «11:09 · 14 dic 2026», «13 dic», «5 h», «Dec 13».
  const TIME_TEXT = /^(\d{1,2}:\d{2}|\d{1,2} [a-zé]{3}|[A-Z][a-z]{2} \d{1,2}|\d+ ?(s|m|min|h)$)/i;
  function isTweetArticle(article) {
    if (article.matches('[data-testid="tweet"]')) return true;
    return Boolean(article.querySelector('[role="group"]') && [...article.querySelectorAll('a[href*="/status/"]')].some((anchor) => TWEET_LINK.test(anchor.getAttribute("href") || "")));
  }
  function tweetArticles(root) {
    const all = [...(root || document).querySelectorAll("article")].filter(isTweetArticle);
    return all.filter((article) => !all.some((other) => other !== article && other.contains(article)));
  }
  // Solo lo que es de este tweet, no de un tweet citado dentro.
  function own(article, selector) {
    return [...article.querySelectorAll(selector)].filter((element) => { const inner = element.closest("article"); return !inner || inner === article; });
  }

  const X_CHROME = /^(traducido del .+|translated from .+|mostrar original|show original|mostrar traducción|show translation|califica esta traducción.*|rate this translation.*|mostrar más|show more|ver más|·)$/i;
  function articleText(article, skip) {
    const blocks = own(article, "div, span").filter((block) => !block.querySelector('[role="group"], article, img[src*="profile_images"], time, video')
      && !block.closest('[role="group"], button, [data-testid="User-Name"]'));
    const best = blocks.map((block) => block.innerText || "").sort((a, b) => b.length - a.length)[0] || "";
    const drop = new Set(skip.filter(Boolean).map((line) => line.trim()));
    return clean(best.split("\n").filter((line) => !drop.has(line.trim()) && !X_CHROME.test(line.trim())).join("\n"));
  }

  function readTweetArticle(article) {
    const links = own(article, 'a[href*="/status/"]');
    // El enlace propio del post es el de la hora; un post citado sin <article> propio también trae enlaces /status/.
    const statusLinks = links.filter((anchor) => TWEET_LINK.test((anchor.getAttribute("href") || "").replace(/\/(photo|video|analytics)\/.*$/, "")));
    const pageId = (location.pathname.match(/status\/(\d+)/) || [])[1];
    const link = links.find((anchor) => anchor.querySelector("time"))
      || statusLinks.find((anchor) => TIME_TEXT.test((anchor.innerText || "").trim()))
      || (pageId && statusLinks.find((anchor) => (anchor.getAttribute("href") || "").includes(`/status/${pageId}`)))
      || statusLinks[0];
    const url = absolute(link?.getAttribute("href"));
    if (!url) return null;
    let handle = "";
    let name = "";
    const nameBox = article.querySelector('[data-testid="User-Name"]');
    if (nameBox) {
      const nameLines = (nameBox.innerText || "").split("\n").map((line) => line.trim()).filter(Boolean);
      handle = (nameLines.find((line) => line.startsWith("@")) || "").replace(/^@/, "");
      name = nameLines[0] && !nameLines[0].startsWith("@") ? nameLines[0] : handle;
    } else {
      handle = (link.getAttribute("href").split("/")[1]) || "";
      const profileLinks = own(article, `a[href="/${handle}"]`);
      name = profileLinks.map((anchor) => anchor.innerText.trim()).find((text) => text && !text.startsWith("@")) || handle;
    }
    const photos = [...new Set(own(article, '[data-testid="tweetPhoto"] img, img[src*="pbs.twimg.com/media"]').map((image) => httpUrl(image.currentSrc || image.src)).filter(Boolean))];
    const video = own(article, "video")[0];
    const poster = httpUrl(video?.getAttribute("poster") || "");
    // El primer bloque con texto de verdad (cuando X traduce el post, el original y la traducción van en bloques distintos).
    // Con X traduciendo el post, el texto puede quedar en un bloque sin lang: entonces vale el bloque dir=auto más largo fuera del nombre.
    const textBox = [...own(article, '[data-testid="tweetText"]'), ...own(article, "div[lang]")].find((box) => clean(box.innerText || "").length > 0)
      || own(article, 'div[dir="auto"], span[dir="auto"]').filter((box) => !box.closest('[data-testid="User-Name"], a, button, [role="group"]') && !/^@\w+$/.test(clean(box.innerText || ""))).sort((a, b) => (b.innerText || "").length - (a.innerText || "").length)[0];
    const avatar = article.querySelector('[data-testid="Tweet-User-Avatar"] img, .x-avatar img, img[src*="profile_images"]');
    let text = clean(textBox?.innerText || "");
    // Último recurso (X nuevo con el post traducido): el bloque con más texto que no sea la cabecera ni los botones.
    if (!text) text = articleText(article, [name, handle && `@${handle}`]);
    return {
      externalId: (url.match(/status\/(\d+)/) || [])[1] || "",
      url: url.replace(/\/(photo|video|analytics)\/.*$/, ""),
      authorName: name,
      authorHandle: handle,
      avatarUrl: httpUrl(avatar?.src || ""),
      text,
      publishedAt: own(article, "time")[0]?.getAttribute("datetime") || "",
      previewUrl: photos[0] || poster,
      photos,
      depth: 0,
      // Post largo cortado en la lista («Mostrar más»): el texto completo solo está en la página del post.
      truncated: Boolean(own(article, '[data-testid="tweet-text-show-more-link"]').length || own(article, 'a[href*="/status/"], button, span[role="button"]').some((element) => SHOW_MORE.test((element.innerText || "").trim()))),
    };
  }

  function tweetPayload(items, kind) {
    const first = items[0];
    const firstLine = first.text.split("\n").find(Boolean) || `Publicación de @${first.authorHandle}`;
    return {
      kind,
      url: first.url,
      title: firstLine.length > 110 ? `${firstLine.slice(0, 107).trim()}…` : firstLine,
      channel: first.authorHandle ? `${first.authorName} (@${first.authorHandle})` : first.authorName,
      description: items.map((item) => item.text).join("\n\n").slice(0, 3_000),
      imageUrl: first.previewUrl,
      publishedAt: first.publishedAt,
      items,
    };
  }

  function readTweet(article) {
    const item = readTweetArticle(article);
    // Sin texto ni imagen propios (p. ej. una cita de un video) se guarda igual: Lúmina completa el post desde su enlace.
    return item ? tweetPayload([item], "tweet") : null;
  }

  // En la página de un tweet guarda también la continuación del hilo escrita por el mismo autor.
  function readXThread(documentRef) {
    const id = (location.pathname.match(/status\/(\d+)/) || [])[1];
    if (!id) return null;
    const items = tweetArticles(documentRef).map(readTweetArticle).filter(Boolean);
    const startIndex = items.findIndex((item) => item.externalId === id);
    if (startIndex < 0) return null;
    const author = items[startIndex].authorHandle;
    const thread = [items[startIndex], ...items.slice(startIndex + 1).filter((item) => item.authorHandle === author)].slice(0, 25);
    return tweetPayload(thread, thread.length > 1 ? "x-thread" : "tweet");
  }

  // Un anuncio entre las respuestas no es un comentario.
  const isAd = (article) => (article.innerText || "").split("\n").some((line) => /^(anuncio|promocionado|ad|promoted)$/i.test(line.trim()));

  // Despliega los «Mostrar más» de un autor. Los que son enlaces no se tocan: sacarían de la página.
  const SHOW_MORE = /^(mostrar más|show more|ver más)$/i;
  async function expandPosts(documentRef, handle) {
    const buttons = tweetArticles(documentRef).filter((article) => readTweetArticle(article)?.authorHandle === handle)
      .flatMap((article) => own(article, '[data-testid="tweet-text-show-more-link"], button, span[role="button"]'))
      .filter((element) => SHOW_MORE.test((element.innerText || "").trim()) && !element.closest("a"));
    buttons.forEach((element) => element.click());
    if (buttons.length) await new Promise((resolve) => setTimeout(resolve, 700));
  }

  // «Con comentarios»: el post, su hilo y las respuestas de otros. X solo tiene en la página lo que está cerca de
  // la pantalla, así que se baja poco a poco juntando lo leído y al final se vuelve a donde estabas.
  async function collectXConversation(documentRef, { maxReplies = 50, steps = 14, threadOnly = false, expand = threadOnly } = {}) {
    const id = (location.pathname.match(/status\/(\d+)/) || [])[1];
    if (!id) return null;
    const seen = new Map();
    const order = [];
    const read = () => tweetArticles(documentRef).filter((article) => !isAd(article)).map(readTweetArticle).filter(Boolean).forEach((item) => {
      if (!item.externalId) return;
      const before = seen.get(item.externalId);
      if (!before || (before.truncated && !item.truncated)) seen.set(item.externalId, item);
      if (before) return;
      order.push(item.externalId);
    });
    const startY = window.scrollY;
    const handle = expand ? tweetArticles(documentRef).map(readTweetArticle).find((item) => item?.externalId === id)?.authorHandle : "";
    if (handle) await expandPosts(documentRef, handle);
    read();
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    for (let step = 0; step < steps; step += 1) {
      const startIndex = order.indexOf(id);
      // Solo el hilo: en cuanto aparece otra persona, el hilo terminó.
      if (threadOnly && startIndex >= 0 && order.slice(startIndex + 1).some((key) => seen.get(key).authorHandle !== seen.get(id).authorHandle)) break;
      if (startIndex >= 0 && order.length - startIndex - 1 >= maxReplies + 25) break;
      const before = document.documentElement.scrollHeight;
      window.scrollBy(0, Math.round(window.innerHeight * 0.85));
      await wait(700);
      if (handle) await expandPosts(documentRef, handle);
      read();
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4 && document.documentElement.scrollHeight === before) break;
    }
    window.scrollTo(0, startY);
    const items = order.map((key) => seen.get(key));
    const startIndex = items.findIndex((item) => item.externalId === id);
    if (startIndex < 0) return null;
    const main = items[startIndex];
    const after = items.slice(startIndex + 1);
    // El hilo del autor va primero; las respuestas de otros (y sus réplicas del autor) quedan como comentarios.
    const thread = [main];
    let index = 0;
    while (index < after.length && after[index].authorHandle === main.authorHandle && thread.length < 25) thread.push(after[index++]);
    if (threadOnly) return tweetPayload(thread, thread.length > 1 ? "x-thread" : "tweet");
    const replies = after.slice(index).filter((item) => item.text || item.previewUrl).slice(0, maxReplies).map((item) => ({ ...item, depth: 1 }));
    const payload = tweetPayload([...thread, ...replies], "x-thread");
    payload.description = thread.map((item) => item.text).join("\n\n").slice(0, 3_000);
    payload.replies = replies.length;
    return payload;
  }

  function readStructuredPage(documentRef) {
    const host = location.hostname.replace(/^www\./, "");
    if (/(^|\.)reddit\.com$/.test(host) && /\/comments\//.test(location.pathname)) return readRedditThread(documentRef);
    if ((host === "x.com" || host === "twitter.com") && /\/status\//.test(location.pathname)) return readXThread(documentRef);
    return null;
  }

  // ---------- Facebook ----------
  // Facebook cambia sus clases a menudo: se usan roles, enlaces y textos, que son más estables.
  const FB_PERMALINK = /\/(posts|permalink|videos|reel|photo|photos|watch|story\.php|groups\/[^/]+\/posts|share\/p)\b|story_fbid=|fbid=/;
  function facebookPermalink(article) {
    const anchors = [...article.querySelectorAll("a[href]")].map((anchor) => absolute(anchor.getAttribute("href"))).filter((href) => /facebook\.com/.test(href) && FB_PERMALINK.test(href));
    const href = anchors[0] || "";
    if (!href) return "";
    try {
      const url = new URL(href);
      // Solo se conservan los parámetros que identifican la publicación (no el rastreo).
      const keep = new URLSearchParams();
      ["story_fbid", "id", "fbid", "v", "set"].forEach((key) => { if (url.searchParams.has(key)) keep.set(key, url.searchParams.get(key)); });
      url.search = keep.toString();
      url.hash = "";
      return url.href;
    } catch { return ""; }
  }
  function readFacebookPost(article) {
    if (!article) return null;
    const url = facebookPermalink(article) || (/\/(posts|permalink|videos|reel|photo)/.test(location.pathname) ? location.href.split("#")[0] : "");
    if (!url) return null;
    const author = clean(article.querySelector("h2 a, h3 a, h4 a, strong a, h2 span, h3 span")?.innerText || "").split("\n")[0];
    const message = article.querySelector('[data-ad-preview="message"], [data-ad-comet-preview="message"], [data-ad-rendering-role="story_message"]');
    // Sin el marcador del mensaje: el bloque de texto más largo que no sea un comentario.
    const blocks = message ? [message] : [...article.querySelectorAll('div[dir="auto"]')].filter((block) => !block.closest('[role="article"] [role="article"]') && !block.closest("ul"));
    const text = clean(blocks.map((block) => block.innerText).sort((a, b) => b.length - a.length)[0] || "");
    const photos = [...article.querySelectorAll("img")].filter((image) => { const rect = image.getBoundingClientRect(); return rect.width >= 200 && rect.height >= 120 && /scontent|fbcdn/.test(image.currentSrc || image.src); }).map((image) => httpUrl(image.currentSrc || image.src)).filter(Boolean);
    if (!text && !photos.length) return null;
    const firstLine = text.split("\n").find(Boolean) || `Publicación de ${author || "Facebook"}`;
    const item = { externalId: (url.match(/(?:story_fbid=|fbid=|posts\/|videos\/|reel\/)(\w+)/) || [])[1] || "", url, authorName: author, authorHandle: "", avatarUrl: "", text, publishedAt: "", previewUrl: photos[0] || "", depth: 0 };
    return { kind: "facebook-post", url, title: firstLine.length > 110 ? `${firstLine.slice(0, 107).trim()}…` : firstLine, channel: author, description: text.slice(0, 3_000), imageUrl: photos[0] || "", publishedAt: "", items: [item] };
  }

  root.LuminaPage = { readStructuredPage, readRedditComment, readTweet, readFacebookPost, tweetArticles, collectXConversation };
})(globalThis);
