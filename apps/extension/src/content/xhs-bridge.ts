// 小红书前台 API 嗅探桥（注入 MAIN world，document_start）。
// 无感包装 fetch/XHR，将命中白名单路径的笔记/评论/博主 JSON 响应缓存到 window.__OCTOPUS_XHS_CACHE__，
// 并通过 postMessage 通知 ISOLATED world 的 page-observer。零 x-s 签名逆向成本。
(function () {
  const CACHE_KEY = "__OCTOPUS_XHS_CACHE__";
  const WHITELIST = [
    "/api/sns/web/v1/feed",
    "/api/sns/web/v1/homefeed",
    "/api/sns/web/v1/user_posted",
    "/api/sns/web/v2/comment/page",
    "/api/sns/web/v1/user/otherinfo",
  ];

  function hit(url: string): boolean {
    return WHITELIST.some((p) => url.includes(p));
  }

  function store(json: unknown) {
    try {
      const w = window as any;
      if (!w[CACHE_KEY]) w[CACHE_KEY] = [];
      const arr = w[CACHE_KEY] as Array<{ url: string; at: number; json: unknown }>;
      arr.push({ url: location.href, at: Date.now(), json });
      if (arr.length > 200) w[CACHE_KEY] = arr.slice(-200);
      w.postMessage({ __octopusXhs: true, json }, "*");
    } catch {
      /* 忽略 */
    }
  }

  function tryParse(text: string): unknown {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  // 包装 fetch
  const origFetch = (window as any).fetch as typeof fetch;
  (window as any).fetch = function (...args: unknown[]): Promise<Response> {
    const p = origFetch.apply(this, args as Parameters<typeof fetch>) as Promise<Response>;
    p.then((res) => {
      try {
        const input = args[0];
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : (input as Request | undefined)?.url;
        if (url && hit(url)) {
          res
            .clone()
            .text()
            .then((t) => {
              const j = tryParse(t);
              if (j) store(j);
            })
            .catch(() => {});
        }
      } catch {
        /* 忽略 */
      }
    }).catch(() => {});
    return p;
  };

  // 包装 XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    (this as any).__octUrl = typeof url === "string" ? url : url.href;
    return (origOpen as any).call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, ...args: unknown[]) {
    this.addEventListener("load", () => {
      try {
        const url = (this as any).__octUrl as string | undefined;
        if (url && hit(url)) {
          const j = tryParse(this.responseText);
          if (j) store(j);
        }
      } catch {
        /* 忽略 */
      }
    });
    return (origSend as any).apply(this, args);
  };
})();
