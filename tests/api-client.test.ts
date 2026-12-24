import {test} from "node:test";
import assert from "node:assert/strict";
import {api,ApiError,readJson} from "../src/api.js";

test("API errors preserve status and turn HTML or truncated JSON into readable messages", async () => {
  for (const response of [
    new Response("<h1>Bad gateway</h1>",{status:502,headers:{"content-type":"text/html"}}),
    new Response('{"error":',{status:504,headers:{"content-type":"application/json"}}),
  ]) {
    await assert.rejects(readJson(response),(error: unknown) => error instanceof ApiError && error.status === response.status && !error.message.includes("<") && !error.message.includes("JSON"));
  }
  await assert.rejects(readJson(Response.json({error:"Изменено другим продавцом"},{status:409})),(error:unknown) => error instanceof ApiError && error.status === 409);
  assert.deepEqual(await readJson(Response.json({ok:true})),{ok:true});
});

test("JSON client preserves zero and false payloads and existing request headers", async () => {
  const original=globalThis.fetch;
  const requests:RequestInit[]=[];
  globalThis.fetch=(async (_url,init) => {requests.push(init!);return Response.json({ok:true});}) as typeof fetch;
  try {
    await api("/test","PUT",false,undefined,{"If-Match":'"revision"'});
    assert.equal(requests[0].body,"false");
    assert.equal(new Headers(requests[0].headers).get("if-match"),'"revision"');
  } finally {globalThis.fetch=original;}
});

test("API client aborts hung requests after timeoutMs with readable ApiError", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = ((_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("Aborted", "AbortError")),
      );
    })) as typeof fetch;
  try {
    await assert.rejects(
      api("/slow", "GET", undefined, undefined, undefined, 40),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 0 &&
        /время ожидания/i.test(err.message),
    );
  } finally {
    globalThis.fetch = original;
  }
});
