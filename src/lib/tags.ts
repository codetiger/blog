import type { CollectionEntry } from 'astro:content';
import { getSortedPosts, withBase } from './posts';

/** Reproduces Ghost's tag slug from a tag name (verified lossless against the export). */
export const slugifyTag = (name: string) =>
  name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export const tagHref = (name: string) => withBase(`tag/${slugifyTag(name)}/`);

/** slug -> { display name, posts (newest first) } across all non-draft posts. */
export async function getTagMap() {
  const posts = await getSortedPosts();
  const map = new Map<string, { name: string; posts: CollectionEntry<'posts'>[] }>();
  for (const post of posts) {
    for (const name of post.data.tags) {
      const slug = slugifyTag(name);
      const entry = map.get(slug) ?? { name, posts: [] };
      entry.posts.push(post);
      map.set(slug, entry);
    }
  }
  return map;
}
