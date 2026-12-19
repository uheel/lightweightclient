import { createViteConfig } from "@radar/core/vite";

const cfg = createViteConfig(1440);
export default {
  ...cfg,
  base: "./",
};
