const test = require("node:test");
const assert = require("node:assert/strict");
const { getStore } = require("@netlify/blobs");

// Exercise the locked SDK. No Netlify credentials, environment discovery or network.
test("Blobs uses strong reads and preserves the conditional write across a competing save", async () => {
  const calls = [];
  const replies = [
    new Response(null, { status: 404 }),
    new Response(null, { status: 200, headers: { etag: '"one"' } }),
    Response.json({ encrypted: 1 }, { headers: { etag: '"one"' } }),
    new Response(null, { status: 412 }),
    new Response(null, { status: 409 }),
    Response.json({ encrypted: 2 }, { headers: { etag: '"two"' } })
  ];
  const store = getStore({
    name: "synthetic", siteID: "test-site", token: "fixture", consistency: "strong",
    region: "us-east-2", edgeURL: "https://cached.invalid", uncachedEdgeURL: "https://strong.invalid",
    async fetch(url, init) {
      const headers = new Headers(init.headers);
      calls.push([url, init.method.toUpperCase(), headers.get("if-match"), headers.get("if-none-match")]);
      return replies.shift();
    }
  });
  const key = "v1/reviews/synthetic";
  const read = () => store.getWithMetadata(key, { type: "json", consistency: "strong" });
  assert.equal(await read(), null);
  assert.equal((await store.setJSON(key, { encrypted: 1 }, { onlyIfNew: true })).modified, true);
  const first = await read();
  assert.equal(first.etag, '"one"');
  for (const options of [{ onlyIfMatch: first.etag }, { onlyIfNew: true }]) {
    assert.equal((await store.setJSON(key, { encrypted: 3 }, options)).modified, false);
  }
  assert.equal((await read()).data.encrypted, 2);
  const address = "https://strong.invalid/region:us-east-2/test-site/site:synthetic/" + key;
  assert.deepEqual(calls, [
    [address, "GET", null, null], [address, "PUT", null, "*"],
    [address, "GET", null, null], [address, "PUT", '"one"', null],
    [address, "PUT", null, "*"], [address, "GET", null, null]
  ]);
});
