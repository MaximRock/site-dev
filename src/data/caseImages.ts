import type { ImageMetadata } from "astro";

const modules = import.meta.glob<{ default: ImageMetadata }>(
  "../assets/cases/**/*.webp",
  { eager: true },
);

const images: Record<string, ImageMetadata> = {};

for (const [path, module] of Object.entries(modules)) {
  images[path.replace("../assets/cases", "/cases")] = module.default;
}

export function caseImage(path: string): ImageMetadata {
  const image = images[path];
  if (!image) {
    throw new Error(`Unknown case image: ${path}`);
  }
  return image;
}
