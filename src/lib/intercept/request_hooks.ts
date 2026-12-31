// 在 MAIN world 包装 fetch 与 XMLHttpRequest，观察 X 网页自己发出的 GraphQL 请求。
// 只观察：不修改、不阻断、不重发请求（架构 §3）。需要的 operation 读取响应体的副本：
// fetch 克隆 Response，XHR 在 load 之后读取；网页拿到的 Promise 与 Response 不变。
// 写操作另外读取请求体：只读字符串形式的 body（fetch 的 init.body、XHR 的 send 参数），
// 不读 Request 对象的 body。请求头只把 `authorization` 交给 onAuthorization（学习 Bearer token），
// 其他请求头（含 Cookie、csrf）一律不读。
// 用户点 X 翻译按钮的那一个请求不是 GraphQL：只看 fetch，读字符串请求体与 HTTP 200 的响应副本。
// 自身逻辑全部包在 try/catch 中，出错不影响网页请求。

import { graphqlOperation } from "../x/graphql_url.ts";
import { isTranslationRequest } from "../x/grok_translation.ts";

type XhrLike = Pick<XMLHttpRequest, "open" | "setRequestHeader"> & { send?: XMLHttpRequest["send"] };

export type HookTarget = {
  fetch: typeof fetch;
  XMLHttpRequest: { prototype: XhrLike };
  location: { href: string };
};

export type HookOptions = {
  /** 是否读取该 operation 的响应体。 */
  capture?: (operation: string) => boolean;
  /** 是否同时读取该 operation 的请求体（须同时满足 capture）。 */
  captureRequestBody?: (operation: string) => boolean;
  /** 读取到的响应体（文本）与 HTTP 状态；requestBody 只在 captureRequestBody 为真且 body 是字符串时有值。 */
  onResponse?: (operation: string, status: number, body: string, requestBody: string | null, url: string) => void;
  /** 网页的 GraphQL 请求带的 `authorization` 请求头的值。 */
  onAuthorization?: (value: string) => void;
  /** 用户点 X 翻译按钮后的请求体与响应体（只看 fetch，只读 HTTP 200 的响应）。 */
  onTranslation?: (status: number, requestBody: string | null, body: string) => void;
};

/** fetch 的 init.headers 中 `authorization` 的值；只读普通对象与 Headers，其他形式不读。 */
function authorizationOf(headers: unknown): string | null {
  if (typeof Headers !== "undefined" && headers instanceof Headers) return headers.get("authorization");
  if (typeof headers !== "object" || headers === null || Array.isArray(headers)) return null;
  for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
    if (name.toLowerCase() === "authorization" && typeof value === "string") return value;
  }
  return null;
}

/** 请求体最多读取的字符数；超过时当作没有请求体。 */
export const MAX_REQUEST_BODY_CHARS = 256 * 1024;

function requestText(body: unknown): string | null {
  return typeof body === "string" && body.length <= MAX_REQUEST_BODY_CHARS ? body : null;
}

/** 取请求的 URL 字符串；只处理 string、URL、Request，其他类型不读取（避免触发网页对象的 getter）。 */
function urlOf(input: unknown): string | null {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  if (typeof Request !== "undefined" && input instanceof Request) return input.url;
  return null;
}

/** XHR 响应的文本；responseType 为 "" / "text" / "json" 以外时不读取。 */
function xhrBody(xhr: XMLHttpRequest): string | null {
  const type = xhr.responseType;
  if (type === "" || type === "text") return xhr.responseText;
  if (type === "json") return xhr.response === null ? null : JSON.stringify(xhr.response);
  return null;
}

export function installRequestHooks(
  target: HookTarget,
  onOperation: (operation: string) => void,
  options: HookOptions = {},
): void {
  const { capture = () => false, captureRequestBody = () => false, onResponse = () => {}, onAuthorization = () => {}, onTranslation } = options;

  /** 没有要求时不读请求头，也不包装 setRequestHeader（产品构建）。 */
  const watchAuthorization = options.onAuthorization !== undefined;
  const learn = (value: string | null): void => {
    try {
      if (value !== null) onAuthorization(value);
    } catch {
      // 自身出错不影响网页。
    }
  };

  /** 识别 operation 并上报；返回需要读取响应体的 operation，否则 null。 */
  const observe = (input: unknown): string | null => {
    try {
      const url = urlOf(input);
      if (url === null) return null;
      const operation = graphqlOperation(url, target.location.href);
      if (operation === null) return null;
      try {
        onOperation(operation);
      } catch {
        // 上报出错不影响读取与网页请求。
      }
      return capture(operation) ? operation : null;
    } catch {
      return null;
    }
  };

  const deliver = (operation: string, status: number, body: string, requestBody: string | null, url: string): void => {
    try {
      onResponse(operation, status, body, requestBody, url);
    } catch {
      // 自身出错不影响网页。
    }
  };

  /** 读取响应的副本；在把 Promise 交给网页之前调用，注册的 then 先于网页的处理函数执行，此时 body 尚未被读取。 */
  const readCopy = (result: Promise<Response>, wanted: (status: number) => boolean, read: (status: number, body: string) => void): void => {
    try {
      result.then(
        (response) => {
          try {
            if (wanted(response.status)) response.clone().text().then((body) => read(response.status, body)).catch(() => {});
          } catch {
            // 无法克隆（例如 body 已被读取）时放弃。
          }
        },
        () => {},
      );
    } catch {
      // 返回值不是 Promise 等异常情况：不读取。
    }
  };

  const originalFetch = target.fetch;
  target.fetch = function (this: unknown, ...args: Parameters<typeof fetch>): Promise<Response> {
    const operation = observe(args[0]);
    let requestBody: string | null = null;
    let translation = false;
    try {
      const init: unknown = args[1];
      if (typeof init === "object" && init !== null) {
        if (operation !== null && captureRequestBody(operation)) requestBody = requestText((init as { body?: unknown }).body);
        const translationUrl = onTranslation === undefined || operation !== null ? null : urlOf(args[0]);
        if (translationUrl !== null && isTranslationRequest(translationUrl, (init as { method?: unknown }).method, target.location.href)) {
          translation = true;
          requestBody = requestText((init as { body?: unknown }).body);
        }
        const url = watchAuthorization ? urlOf(args[0]) : null;
        if (url !== null && graphqlOperation(url, target.location.href) !== null) learn(authorizationOf((init as { headers?: unknown }).headers));
      }
    } catch {
      // 读取失败时不带请求体。
    }
    const result: Promise<Response> = Reflect.apply(originalFetch, this, args);
    if (operation !== null) readCopy(result, () => true, (status, body) => deliver(operation, status, body, requestBody, urlOf(args[0]) ?? ""));
    else if (translation) readCopy(result, (status) => status === 200, (status, body) => onTranslation?.(status, requestBody, body));
    return result;
  };

  const proto = target.XMLHttpRequest.prototype;
  /** 每个 XHR 当前请求需要读取的 operation；同一个 XHR 可能被多次 open。 */
  const xhrOperations = new WeakMap<XMLHttpRequest, string | null>();
  /** 每个 XHR 当前请求的网址（交给 onResponse，用于读取 variables）。 */
  const xhrUrls = new WeakMap<XMLHttpRequest, string>();
  /** 当前请求是 GraphQL 请求的 XHR（只对它们看 authorization 头）。 */
  const graphqlXhrs = new WeakSet<XMLHttpRequest>();
  /** 每个 XHR 当前请求的请求体（只记需要的 operation）。 */
  const xhrRequestBodies = new WeakMap<XMLHttpRequest, string | null>();

  const originalOpen = proto.open;
  // 用剩余参数原样转发：open(method, url) 与 open(method, url, undefined) 的行为不同。
  proto.open = function (this: XMLHttpRequest, ...args: unknown[]): void {
    const operation = observe(args[1]);
    try {
      if (!xhrOperations.has(this) && operation !== null) {
        this.addEventListener("load", function (this: XMLHttpRequest) {
          try {
            const current = xhrOperations.get(this);
            const body = current ? xhrBody(this) : null;
            if (current && body !== null) deliver(current, this.status, body, xhrRequestBodies.get(this) ?? null, xhrUrls.get(this) ?? "");
          } catch {
            // 自身出错不影响网页。
          }
        });
      }
      if (xhrOperations.has(this) || operation !== null) xhrOperations.set(this, operation);
      xhrRequestBodies.delete(this);
      const url = urlOf(args[1]);
      if (url !== null) xhrUrls.set(this, url);
      else xhrUrls.delete(this);
      if (url !== null && graphqlOperation(url, target.location.href) !== null) graphqlXhrs.add(this);
      else graphqlXhrs.delete(this);
    } catch {
      // 自身出错不影响网页。
    }
    Reflect.apply(originalOpen, this, args);
  } as typeof proto.open;

  const originalSend = proto.send;
  if (typeof originalSend === "function") {
    proto.send = function (this: XMLHttpRequest, ...args: unknown[]): void {
      try {
        const current = xhrOperations.get(this);
        if (current && captureRequestBody(current)) xhrRequestBodies.set(this, requestText(args[0]));
      } catch {
        // 自身出错不影响网页。
      }
      Reflect.apply(originalSend, this, args);
    } as XMLHttpRequest["send"];
  }

  if (watchAuthorization) {
    const originalSetRequestHeader = proto.setRequestHeader;
    // 只看 GraphQL 请求的 authorization 头（学习 Bearer token）；其他请求头不读。
    proto.setRequestHeader = function (this: XMLHttpRequest, ...args: unknown[]): void {
      try {
        if (graphqlXhrs.has(this) && typeof args[0] === "string" && args[0].toLowerCase() === "authorization" && typeof args[1] === "string") {
          learn(args[1]);
        }
      } catch {
        // 自身出错不影响网页。
      }
      Reflect.apply(originalSetRequestHeader, this, args);
    } as typeof proto.setRequestHeader;
  }
}
