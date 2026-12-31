// 用户缓存：按 handle 查、不分大小写、handle 换人用、保留已有的名称、上限淘汰。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_USER_CACHE, addToUserCache, findByHandle, memoryUserCache } from "./user_cache.ts";

const user = (rest_id: string, handle: string | null, name: string | null = null) => ({ rest_id, handle, name, followers_count: null, following_count: null });

test("按 handle 查，不分大小写；同一 handle 有几条时取最近看到的", async () => {
  const store = memoryUserCache();
  await addToUserCache(store, [user("1", "Some_One", "旧主人")], 1000);
  await addToUserCache(store, [user("2", "some_one", "新主人")], 2000);
  assert.equal((await findByHandle(store, "SOME_ONE"))?.rest_id, "2");
  await addToUserCache(store, [user("1", "renamed")], 3000);
  assert.equal((await findByHandle(store, "some_one"))?.rest_id, "2");
  assert.equal((await findByHandle(store, "Renamed"))?.name, "旧主人");
  assert.equal(await findByHandle(store, "nobody"), null);
});

test("只存四项资料与查找用的小写 handle；没有 handle、名称时保留已有的", async () => {
  const store = memoryUserCache();
  await addToUserCache(store, [{ ...user("1", "A", "甲"), followers_count: 5 }], 1);
  await addToUserCache(store, [user("1", null, null), user("2", null, "乙")], 2);
  assert.deepEqual(store.map.get("1"), { rest_id: "1", handle: "A", name: "甲", seen_at: 2, handle_key: "a" });
  assert.deepEqual(store.map.get("2"), { rest_id: "2", handle: null, name: "乙", seen_at: 2 });
});

test("超过上限淘汰最久没看到的", async () => {
  const store = memoryUserCache();
  await addToUserCache(store, [user("1", "a"), user("2", "b")], 1, 3);
  await addToUserCache(store, [user("3", "c")], 2, 3);
  await addToUserCache(store, [user("1", "a")], 3, 3);
  await addToUserCache(store, [user("4", "d")], 4, 3);
  assert.deepEqual([...store.map.keys()].sort(), ["1", "3", "4"]);
  assert.equal(MAX_USER_CACHE, 5000);
});
