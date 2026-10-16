// card_assets.bin is bundled as an ArrayBuffer (wrangler.toml [[rules]] type = "Data").
declare module '*.bin' {
  const data: ArrayBuffer;
  export default data;
}
