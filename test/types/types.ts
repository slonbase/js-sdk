// Checked by the compiler, never run: how the types are meant to be used.
import Slonbase, { ClientResponseError, SlonbaseError, type ListResult, type RecordModel } from "../../dist/index.js";
import type { RecordService } from "../../dist/index.js";

interface Post {
  id: string;
  title: string;
}

const sb = new Slonbase("https://app.test");

export async function untyped() {
  const record: RecordModel = await sb.collection("posts").getOne("id");
  const anything: number = record.whatever;
  const typed: ListResult<Post> = await sb.collection("posts").getList<Post>(1, 20, { filter: "a", custom: 1 });
  const post: Post = await sb.collection<Post>("posts").create({ title: "one" });
  // @ts-expect-error a post has no such field
  post.missing;
  const stop = await sb.collection<Post>("posts").subscribe("*", (e) => e.record.title.toUpperCase());
  await stop();
  return [anything, typed];
}

// the pattern PocketBase documents for typing a client
interface TypedSlonbase extends Slonbase {
  collection(idOrName: "posts"): RecordService<Post>;
  collection<T = RecordModel>(idOrName: string): RecordService<T>;
}
export async function pattern() {
  const typed = new Slonbase("https://app.test") as TypedSlonbase;
  const post = await typed.collection("posts").getOne("id");
  post.title.toUpperCase();
  // @ts-expect-error a post has no such field
  post.missing;
}

export function errors(error: unknown) {
  if (error instanceof ClientResponseError) return error.fieldErrors.title?.message;
  return new SlonbaseError().status;
}

export async function features() {
  const posts = sb.collection<Post>("posts");
  const post: Post = await posts.upsert({ title: "a" }, { onConflict: ["title"] });
  const found: ListResult<Post> = await posts.search("a", { in: "title", fields: "id", perPage: 5 });
  // @ts-expect-error it must say what to search in
  posts.search("a", {});
  await posts.nearest("v", new Float32Array(3), { perPage: 1 });
  await posts.nearest("loc", { lon: 1, lat: 2 });
  const { items } = await posts.aggregate<{ status: string; total: number }>({ aggregate: ["sum(n) as total"] });
  const history = await posts.getHistory("id");
  const stop = await sb.topic<{ text: string }>("room").subscribe((message) => message.text.trim());
  await stop();
  return [post, found, items[0]!.total.toFixed(), history.items[0]!.after?.title?.trim()];
}
