// Checked by the compiler, never run: how the types are meant to be used.
import Slonbase, { ClientResponseError, SlonbaseError, type ListResult, type RecordModel } from "../../dist/index.js";
import type { RecordService } from "../../dist/index.js";
import { admin } from "../../dist/admin.js";
import type { PostsRecord, Schema } from "./schema.js";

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

// --- with the types that `npx slonbase types` writes
export async function withSchema(anyName: string) {
  const app = new Slonbase<Schema>("https://app.test");
  const posts = app.collection("posts");
  const post = await posts.getOne("id", { expand: "author" });
  const status: "draft" | 'say "hi"' = post.status;
  const name: string | undefined = post.expand?.author?.email;
  // @ts-expect-error a post has no such field
  post.missing;
  const page: ListResult<PostsRecord> = await posts.search("a", { in: "title" });

  await posts.create({ title: "a", status: "draft", due: new Date(), cover: new Blob([]), tags: ["a"] });
  await posts.create(new FormData());
  // @ts-expect-error it needs a status
  await posts.create({ title: "a" });
  // @ts-expect-error there is no such status
  await posts.update("id", { status: "other" });
  // @ts-expect-error there is no such field
  await posts.update("id", { titel: "a" });
  await posts.update("id", { "views+": 1, "tags-": "a", "photos-": ["a.png"] });
  await posts.upsert({ slug: "a", title: "b" }, { onConflict: "slug" });
  await posts.subscribe("*", (e) => e.record.title.trim());
  // @ts-expect-error a view can't be written
  await app.collection("post_stats").create({ total: 1 });
  const { record } = await app.collection("users").authWithPassword("a", "b");
  const verified: boolean = record.verified;

  const batch = app.createBatch();
  batch.collection("posts").create({ title: "a", status: "draft" });
  // @ts-expect-error there is no such field
  batch.collection("posts").update("id", { titel: "a" });
  batch.collection(anyName).create({ anything: 1 });

  // names it doesn't know, and types of one's own, work as without a schema
  const other: RecordModel = await app.collection(anyName).getOne("id");
  const own: Post = await app.collection<Post>("elsewhere").getOne("id");
  app.files.getURL(post, post.cover);

  // wherever any client does
  const loose: Slonbase = app;
  const ops = admin(app);
  admin(sb);
  const { queued } = await ops.templates.send("id", { to: ["a@b.co"] }, { idempotencyKey: "k" });
  // @ts-expect-error there is no such role
  await ops.team.createKey({ name: "a", role: "root" });
  return [status, name, page, verified, other, own, loose, queued];
}
