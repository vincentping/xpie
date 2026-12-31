import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_REQUEST_BODY_CHARS, installRequestHooks, type HookTarget } from "./request_hooks.ts";

type FetchCall = { thisArg: unknown; args: unknown[] };

function makeTarget(fetchImpl: (...args: unknown[]) => Promise<Response>) {
  const fetchCalls: FetchCall[] = [];
  const xhrCalls: Array<{ method: string; args: unknown[] }> = [];
  class FakeXhr {
    open(...args: unknown[]): void {
      xhrCalls.push({ method: "open", args });
    }
    setRequestHeader(...args: unknown[]): void {
      xhrCalls.push({ method: "setRequestHeader", args });
    }
  }
  const target = {
    fetch: function (this: unknown, ...args: unknown[]) {
      fetchCalls.push({ thisArg: this, args });
      return fetchImpl(...args);
    } as typeof fetch,
    XMLHttpRequest: FakeXhr as unknown as HookTarget["XMLHttpRequest"],
    location: { href: "https://x.com/home" },
  } satisfies HookTarget;
  return { target, fetchCalls, xhrCalls, FakeXhr };
}

test("包装后 fetch 返回值与原始一致，并上报 operation", async () => {
  const response = new Response('{"data":{"marker":1}}', { status: 200 });
  const { target, fetchCalls } = makeTarget(async () => response);
  const seen: string[] = [];
  installRequestHooks(target, (op) => seen.push(op));

  const init = { method: "POST" };
  const result = await target.fetch("/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D", init);

  assert.equal(result, response, "应是同一个 Response 对象");
  assert.equal(await result.text(), '{"data":{"marker":1}}');
  assert.deepEqual(seen, ["HomeTimeline"]);
  assert.equal(fetchCalls.length, 1);
  assert.deepEqual(fetchCalls[0]?.args, ["/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D", init]);
});

test("fetch 原样转发 this 与参数个数", async () => {
  const { target, fetchCalls } = makeTarget(async () => new Response(""));
  installRequestHooks(target, () => {});
  const receiver = { fetch: target.fetch };
  await receiver.fetch("/home");
  await target.fetch.call(undefined, new URL("https://x.com/i/api/graphql/a/Op"));
  assert.equal(fetchCalls[0]?.thisArg, receiver);
  assert.equal(fetchCalls[0]?.args.length, 1);
  assert.equal(fetchCalls[1]?.thisArg, undefined);
});

test("原始 fetch 的失败原样传给网页", async () => {
  const failure = new TypeError("network");
  const { target } = makeTarget(async () => {
    throw failure;
  });
  installRequestHooks(target, () => {});
  await assert.rejects(target.fetch("/i/api/graphql/a/Op"), (error) => error === failure);
});

test("上报回调出错不影响 fetch", async () => {
  const response = new Response("ok");
  const { target } = makeTarget(async () => response);
  installRequestHooks(target, () => {
    throw new Error("bridge broken");
  });
  assert.equal(await target.fetch("/i/api/graphql/a/Op"), response);
});

test("Request 对象与 URL 对象都能识别；非 GraphQL 请求不上报", async () => {
  const { target } = makeTarget(async () => new Response(""));
  const seen: string[] = [];
  installRequestHooks(target, (op) => seen.push(op));
  await target.fetch(new Request("https://x.com/i/api/graphql/r1/FromRequest"));
  await target.fetch(new URL("https://x.com/i/api/graphql/u1/FromUrl"));
  await target.fetch("/i/api/1.1/friends/list.json");
  await target.fetch("https://abs.twimg.com/responsive-web/client-web/main.js");
  assert.deepEqual(seen, ["FromRequest", "FromUrl"]);
});

test("其他类型的输入不读取，原样交给原始 fetch", async () => {
  const { target, fetchCalls } = makeTarget(async () => new Response(""));
  const seen: string[] = [];
  installRequestHooks(target, (op) => seen.push(op));
  let touched = false;
  const weird = {
    get url(): string {
      touched = true;
      throw new Error("getter");
    },
    toString: () => "/i/api/graphql/a/Weird",
  };
  await target.fetch(weird as unknown as string);
  assert.equal(touched, false);
  assert.deepEqual(seen, []);
  assert.equal(fetchCalls[0]?.args[0], weird);
});

test("XHR open 与 setRequestHeader 原样转发参数，open 上报 operation", () => {
  const { target, xhrCalls, FakeXhr } = makeTarget(async () => new Response(""));
  const seen: string[] = [];
  installRequestHooks(target, (op) => seen.push(op));

  const xhr = new FakeXhr();
  xhr.open("GET", "/i/api/graphql/def456/UserByScreenName?variables=%7B%7D");
  xhr.open("POST", "/i/api/graphql/x/Sync", false, undefined, undefined);
  xhr.setRequestHeader("content-type", "application/json");

  assert.deepEqual(seen, ["UserByScreenName", "Sync"]);
  assert.deepEqual(xhrCalls, [
    { method: "open", args: ["GET", "/i/api/graphql/def456/UserByScreenName?variables=%7B%7D"] },
    { method: "open", args: ["POST", "/i/api/graphql/x/Sync", false, undefined, undefined] },
    { method: "setRequestHeader", args: ["content-type", "application/json"] },
  ]);
});

test("上报回调出错不影响 XHR open", () => {
  const { target, xhrCalls, FakeXhr } = makeTarget(async () => new Response(""));
  installRequestHooks(target, () => {
    throw new Error("bridge broken");
  });
  new FakeXhr().open("GET", "/i/api/graphql/a/Op");
  assert.equal(xhrCalls.length, 1);
});

// —— 读取响应体 ——

class LoadableXhr {
  responseType = "";
  responseText = "";
  response: unknown = null;
  status = 0;
  readonly opened: unknown[][] = [];
  private readonly listeners: Array<(this: unknown) => void> = [];
  open(...args: unknown[]): void {
    this.opened.push(args);
  }
  setRequestHeader(..._args: unknown[]): void {}
  readonly sent: unknown[][] = [];
  send(...args: unknown[]): void {
    this.sent.push(args);
  }
  addEventListener(_type: string, listener: (this: unknown) => void): void {
    this.listeners.push(listener);
  }
  finish(status: number, text: string): void {
    this.status = status;
    this.responseText = text;
    this.response = text;
    for (const listener of this.listeners) listener.call(this);
  }
  get listenerCount(): number {
    return this.listeners.length;
  }
}

function captureTarget(fetchImpl: () => Promise<Response>) {
  return {
    fetch: fetchImpl as unknown as typeof fetch,
    // 每个测试一个新子类：包装装在子类的原型上，测试之间互不叠加。
    XMLHttpRequest: class extends LoadableXhr {} as unknown as HookTarget["XMLHttpRequest"],
    location: { href: "https://x.com/home" },
  } satisfies HookTarget;
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

test("fetch：读取指定 operation 的响应副本；网页拿到同一个 Promise 与完整的 body", async () => {
  const body = '{"data":{"home":1}}';
  const original = Promise.resolve(new Response(body, { status: 200 }));
  const target = captureTarget(() => original);
  const captured: Array<[string, number, string]> = [];
  const urls: string[] = [];
  installRequestHooks(target, () => {}, {
    capture: (op) => op === "HomeTimeline",
    onResponse: (op, status, text, _request, url) => {
      captured.push([op, status, text]);
      urls.push(url);
    },
  });

  const returned = target.fetch("/i/api/graphql/a/HomeTimeline");
  assert.equal(returned, original, "应返回原始 Promise");
  assert.equal(await (await returned).text(), body);
  await settle();
  assert.deepEqual(captured, [["HomeTimeline", 200, body]]);
  assert.deepEqual(urls, ["/i/api/graphql/a/HomeTimeline"], "回调带请求网址（C.3 从中读 variables）");
});

test("fetch：不需要的 operation 不读取响应体", async () => {
  const target = captureTarget(async () => new Response("x"));
  const captured: string[] = [];
  installRequestHooks(target, () => {}, { capture: (op) => op === "HomeTimeline", onResponse: (op) => captured.push(op) });
  await target.fetch("/i/api/graphql/a/Other");
  await settle();
  assert.deepEqual(captured, []);
});

test("fetch：读取回调出错不影响网页", async () => {
  const target = captureTarget(async () => new Response("ok"));
  installRequestHooks(target, () => {}, {
    capture: () => true,
    onResponse: () => {
      throw new Error("broken");
    },
  });
  assert.equal(await (await target.fetch("/i/api/graphql/a/Op")).text(), "ok");
  await settle();
});

test("fetch：网页的请求失败时不读取，失败原样传给网页", async () => {
  const failure = new TypeError("network");
  const target = captureTarget(() => Promise.reject(failure));
  const captured: string[] = [];
  installRequestHooks(target, () => {}, { capture: () => true, onResponse: (op) => captured.push(op) });
  await assert.rejects(target.fetch("/i/api/graphql/a/Op"), (error) => error === failure);
  await settle();
  assert.deepEqual(captured, []);
});

test("XHR：load 后读取响应文本；同一个 XHR 再次 open 其他 operation 时不读取", () => {
  const target = captureTarget(async () => new Response(""));
  const captured: Array<[string, number, string, string]> = [];
  installRequestHooks(target, () => {}, {
    capture: (op) => op === "UserByScreenName",
    onResponse: (op, status, text, _request, url) => captured.push([op, status, text, url]),
  });
  const xhr = new (target.XMLHttpRequest as unknown as typeof LoadableXhr)();
  xhr.open("GET", "/i/api/graphql/d/UserByScreenName");
  xhr.finish(200, '{"data":{}}');
  xhr.open("GET", "/i/api/graphql/d/Other");
  xhr.finish(200, "other");
  assert.deepEqual(captured, [["UserByScreenName", 200, '{"data":{}}', "/i/api/graphql/d/UserByScreenName"]]);
  assert.equal(xhr.listenerCount, 1, "同一个 XHR 只加一个监听");
});

test("XHR：不需要读取的请求不加监听", () => {
  const target = captureTarget(async () => new Response(""));
  installRequestHooks(target, () => {}, { capture: () => false });
  const xhr = new (target.XMLHttpRequest as unknown as typeof LoadableXhr)();
  xhr.open("GET", "/i/api/graphql/d/UserByScreenName");
  assert.equal(xhr.listenerCount, 0);
});

// —— 读取写操作的请求体 ——

test("fetch：指定的 operation 同时读取字符串请求体；其他 operation 不读，参数原样转发", async () => {
  const fetchArgs: unknown[][] = [];
  const target = captureTarget(async () => new Response('{"data":{"favorite_tweet":"Done"}}'));
  const inner = target.fetch;
  target.fetch = ((...args: unknown[]) => {
    fetchArgs.push(args);
    return (inner as (...a: unknown[]) => Promise<Response>)(...args);
  }) as typeof fetch;
  const captured: Array<[string, string | null]> = [];
  installRequestHooks(target, () => {}, {
    capture: () => true,
    captureRequestBody: (op) => op === "FavoriteTweet",
    onResponse: (op, _status, _body, requestBody) => captured.push([op, requestBody]),
  });
  const init = { method: "POST", body: '{"variables":{"tweet_id":"1"}}' };
  await target.fetch("/i/api/graphql/a/FavoriteTweet", init);
  await target.fetch("/i/api/graphql/a/HomeTimeline", { method: "POST", body: "{}" });
  await target.fetch("/i/api/graphql/a/FavoriteTweet", { method: "POST", body: new Blob(["x"]) });
  await target.fetch("/i/api/graphql/a/FavoriteTweet", { method: "POST", body: "x".repeat(MAX_REQUEST_BODY_CHARS + 1) });
  await settle();
  assert.deepEqual(captured, [
    ["FavoriteTweet", '{"variables":{"tweet_id":"1"}}'],
    ["HomeTimeline", null],
    ["FavoriteTweet", null],
    ["FavoriteTweet", null],
  ]);
  assert.equal(fetchArgs[0]?.[1], init, "网页的 init 原样转发");
});

test("XHR：send 的字符串请求体随响应交出；send 参数原样转发；再次 open 后不沿用旧请求体", () => {
  const target = captureTarget(async () => new Response(""));
  const captured: Array<[string, string | null]> = [];
  installRequestHooks(target, () => {}, {
    capture: (op) => op === "CreateTweet",
    captureRequestBody: (op) => op === "CreateTweet",
    onResponse: (op, _status, _body, requestBody) => captured.push([op, requestBody]),
  });
  const xhr = new (target.XMLHttpRequest as unknown as typeof LoadableXhr)();
  xhr.open("POST", "/i/api/graphql/d/CreateTweet");
  xhr.send('{"variables":{}}');
  xhr.finish(200, '{"data":{}}');
  xhr.open("POST", "/i/api/graphql/d/CreateTweet");
  xhr.send();
  xhr.finish(200, '{"data":{}}');
  assert.deepEqual(captured, [
    ["CreateTweet", '{"variables":{}}'],
    ["CreateTweet", null],
  ]);
  assert.deepEqual(xhr.sent, [['{"variables":{}}'], []]);
});

test("XHR：请求体回调出错不影响 send", () => {
  const target = captureTarget(async () => new Response(""));
  installRequestHooks(target, () => {}, {
    capture: () => true,
    captureRequestBody: () => {
      throw new Error("broken");
    },
  });
  const xhr = new (target.XMLHttpRequest as unknown as typeof LoadableXhr)();
  xhr.open("POST", "/i/api/graphql/d/CreateTweet");
  xhr.send("body");
  assert.deepEqual(xhr.sent, [["body"]]);
});

// —— 学习 Bearer token ——

test("没有要求 authorization（产品构建）：不包装 setRequestHeader，不读请求头", async () => {
  const target = captureTarget(async () => new Response("{}"));
  const before = target.XMLHttpRequest.prototype.setRequestHeader;
  installRequestHooks(target, () => {}, { onAuthorization: undefined });
  assert.equal(target.XMLHttpRequest.prototype.setRequestHeader, before);
  let read = false;
  await target.fetch("/i/api/graphql/a/Op", { get headers() { read = true; return {}; } } as RequestInit);
  assert.equal(read, false);
});

test("只从 GraphQL 请求的 authorization 头学习；其他请求头与非 GraphQL 请求不读", async () => {
  const target = captureTarget(async () => new Response("{}"));
  const learned: string[] = [];
  installRequestHooks(target, () => {}, { onAuthorization: (value) => learned.push(value) });
  const xhr = new (target.XMLHttpRequest as unknown as typeof LoadableXhr)();
  xhr.open("GET", "/i/api/graphql/d/AnyOperation");
  xhr.setRequestHeader("x-csrf-token", "secret");
  xhr.setRequestHeader("Authorization", "Bearer xhr-token");
  xhr.open("GET", "/home.json");
  xhr.setRequestHeader("authorization", "Bearer not-graphql");
  await target.fetch("/i/api/graphql/a/Op", { headers: { Authorization: "Bearer fetch-token", "x-csrf-token": "secret" } });
  await target.fetch("/i/api/graphql/a/Op", { headers: new Headers({ authorization: "Bearer headers-token" }) });
  await target.fetch("/other", { headers: { authorization: "Bearer not-graphql" } });
  assert.deepEqual(learned, ["Bearer xhr-token", "Bearer fetch-token", "Bearer headers-token"]);
});

test("学习回调出错不影响网页的请求头", () => {
  const target = captureTarget(async () => new Response("{}"));
  installRequestHooks(target, () => {}, {
    onAuthorization: () => {
      throw new Error("broken");
    },
  });
  const xhr = new (target.XMLHttpRequest as unknown as typeof LoadableXhr)();
  xhr.open("GET", "/i/api/graphql/d/Op");
  assert.doesNotThrow(() => xhr.setRequestHeader("authorization", "Bearer x"));
});

test("翻译请求：只读 HTTP 200；失败、过长或不是字符串的请求体不影响网页，回调出错也不影响", async () => {
  const url = "https://api.x.com/2/grok/translation.json";
  let reply = () => new Response("ok", { status: 200 });
  const { target } = makeTarget(async () => reply());
  const seen: unknown[][] = [];
  installRequestHooks(target, () => {}, {
    onTranslation: (...args) => {
      seen.push(args);
      throw new Error("回调出错");
    },
  });
  const send = async (init?: object) => {
    const text = await (await target.fetch(url, init as RequestInit)).text();
    await new Promise((r) => setTimeout(r, 5));
    return text;
  };
  assert.equal(await send({ method: "POST", body: "{}" }), "ok");
  assert.equal(await send({ method: "POST", body: "x".repeat(MAX_REQUEST_BODY_CHARS + 1) }), "ok");
  assert.equal(await send({ method: "POST", body: new Blob(["{}"]) }), "ok");
  assert.deepEqual(seen, [[200, "{}", "ok"], [200, null, "ok"], [200, null, "ok"]]);

  assert.equal(await send(), "ok", "没有 init 时是 GET");
  reply = () => new Response("limited", { status: 429 });
  assert.equal(await send({ method: "POST", body: "{}" }), "limited");
  assert.equal(seen.length, 3);
});
