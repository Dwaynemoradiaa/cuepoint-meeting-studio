import test from "node:test";
import assert from "node:assert/strict";
import { parseInvite } from "../frontend/src/invites.mjs";
const origin = "https://meet.example.test/";
const rid = "a123456789abcdef",
  token = "W_h5Uv-aIWP0n1vDiFxIytiF";
const route = "join/" + rid + "/" + token;
test("lobby accepts the host's full invitation, including both supported room ID lengths", () => {
  assert.deepEqual(parseInvite(origin + "#" + route, origin), { id: rid, invite: token, route });
  assert.equal(parseInvite("#" + route.replace(rid, rid + rid), origin).id.length, 32);
});
test("lobby keeps incomplete, foreign, and non-HTTP invites out of room navigation", () => {
  for (const value of [
    "",
    "not a link",
    rid,
    origin + "#join/" + rid,
    origin + "#join/" + rid + "/short",
    "https://another.test/#" + route,
    origin + "outside#" + route,
    "javascript:alert(1)",
  ]) {
    assert.throws(() => parseInvite(value, origin));
  }
});
