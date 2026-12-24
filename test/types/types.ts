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
