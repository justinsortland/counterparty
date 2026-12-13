import type { FullConfig } from "@playwright/test";

// In Next.js 16.2.1, `next start` never answers for an image again if the first
// request for it is cancelled while the image is being optimized. Tests that leave
// the landing page early can cause that, so every image is optimized up front.
export default async function globalSetup(config: FullConfig) {
  const { baseURL } = config.projects[0].use;
  const html = await (await fetch(`${baseURL}/`)).text();
  const urls = new Set(html.replaceAll("&amp;", "&").match(/\/_next\/image\?url=[^\s"&]+&w=\d+&q=\d+/g));
  if (urls.size === 0) throw new Error("No images found on the landing page");
  for (const url of urls) {
    const response = await fetch(`${baseURL}${url}`, { headers: { accept: "image/avif,image/webp,*/*" } });
    if (!response.ok) throw new Error(`${response.status} for ${url}`);
    await response.arrayBuffer();
  }
}
