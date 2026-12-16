# 素材来源与许可说明

## `assets/whale-navigator.jpg`

- **用途**：本插件 HUD 的原创鲸鱼娘头像「小澜 · 鲸鱼领航员」；构建时以 data URL 内嵌进 `client.js`，宿主同时在同源 `/api/skydive/avatar` 提供该静态文件的镜像；不加载其它插件的图片。
- **生成方式**：2026-12-16 通过 Pollinations 文本生成图片接口（`https://image.pollinations.ai/prompt/...`，`model=flux`，`seed=7`，原始返回 768×768 JPEG）。生成时只输入下面的文本提示词，**没有上传、输入或引用任何第三方角色图片、立绘或现有挂件素材**。
- **后处理**：用 macOS `sips -c 720 720 --cropOffset 0 24` 裁成 720×720，去掉底部生成服务的水印区域，不改变角色造型；保存为 `assets/whale-navigator.jpg`（44 KB 左右）。
- **提示词**：

```text
cute chibi anime girl whale navigator mascot, soft pastel blueberry long hair with ahoge, big sparkling aqua eyes, white sailor beret with tiny gold star, small whale tail fin hair ornament, navy blue and white sailor cape, sea-glass ribbon bow, tiny round compass wheel, kawaii sticker portrait, clean thick soft outline, glossy cel shading, professional anime illustration, centered head and shoulders, circular badge composition, pale pastel blue radial background, no text, no watermark
```

- **说明**：这是本项目用文本提示生成的原创 AI 插画，用来替代 v0.1.2 对 `dsh-whale-widget` 现有角色图的运行时引用（该挂件的美术素材不在 MIT 范围；其社区二创图库也明确说明投稿作品不在仓库代码许可内）。本插件不再请求 `/dsh-whale/image.png`、`DSniang` 或任何第三方角色图片。
- **离线回退**：`src/client.jsx` 中内置的原创矢量水手导航员 SVG 仅在本插件头像路由加载失败时显示，同样由本项目绘制，不使用第三方素材。
