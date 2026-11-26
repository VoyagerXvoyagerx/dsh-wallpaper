# DSH Wallpaper — 桌面照片壁纸

给 [DeepSeek Harness](https://github.com/deepseek-ai) Web GUI 铺一张**半透明照片壁纸**：照片画在界面最底层，聊天区与侧栏表面变成半透明，文字、菜单、输入框仍使用主题色，可读性不受影响。

- 从任意本地文件夹**按天轮播**，也可**随时手动切换**任意一张
- 可调界面不透明度（15%–98%），**每张图片分别记忆**
- 横图保留中间、竖图保留下半部分
- 支持 Windows / macOS / Linux 路径，可在设置里粘贴路径或打开系统文件夹选择器

## 预览

![默认壁纸](assets/preview.png)

## 功能

- **每日轮播**：Host 扫描图片目录（JPG / JPEG / PNG / WebP / GIF / AVIF），按文件名自然排序，用「本地日期」取模选当天图片；页面每 60 秒以及切回前台时检查是否跨天，跨天自动换图。
- **随时切换**（设置 → 壁纸 → 当前背景）：缩略图条列出目录里所有图片，点一张立即生效；或「上一张 / 下一张」。
  - 选择按**文件名**记录（不是"从今天往后数几张"），高亮的缩略图与实际背景始终一致。
  - 手动选择会保留；刷新页面、跨天或点「恢复每日轮播」时回到按日轮播。
- **壁纸文件夹可改**：粘贴路径或点「打开文件夹…」调用系统选择器；校验通过后立即生效并写盘，重启后沿用。
- **自定义照片**：可选单张本地图片（自动缩到 1920 px，只存当前浏览器）或粘贴图片 URL，覆盖整个文件夹轮播。
- **界面不透明度**：15%–98%，默认 50%；按图片分别记忆，云海这类需要更透的图可以单独调低。
- **显示壁纸开关**：一键关闭，恢复原始主题观感。
- 内置一张原创「黎明湖畔」图，作为尚未选择目录时的兜底。

## 安装

在 DSH 中由插件管理器安装本目录（绝对路径）：

```text
plugin_manager → install_bundle → target: <本仓库绝对路径>
```

安装后：

- 插件列表出现「桌面照片壁纸」
- 设置（侧栏底部齿轮）→ **壁纸**
- 更新代码后先 `remove_bundle` 再 `install_bundle`（HMR 下即时生效）

## 配置

| 项 | 位置 | 说明 |
|---|---|---|
| 壁纸目录 | 设置 → 壁纸 → 壁纸文件夹 | 即时生效，写入 `$DSH_HOME/wallpaper/folder.json` |
| 目录初值 | `cordis.patch.yml` 行 `config.directory` | 显式配置且不等于内置默认值时优先于已保存状态 |
| 不透明度 / 开关 / 自定义照片 | 当前浏览器 localStorage | 跟随浏览器，不跨设备 |

内置默认目录是 `~/Pictures/wallpapers`（不存在时状态栏会提示，直接在设置里改成你的目录即可）。

## 图片比例与裁剪

背景用 `background-size: cover` 铺满窗口，**任何尺寸、任何比例都能用**，只是会裁掉一个方向的边缘：

| 图片方向 | 裁剪 | 保留 |
|---|---|---|
| 横图（宽 > 高） | 左右 | 水平居中 |
| 竖图（宽 < 高） | 上下 | **下半部分** |
| 正方形 | 左右 | 居中 |

宽高比在图片加载后测得；测得前按横图居中处理，加载完立即纠正。

## 跨系统路径解析

- **Windows**：`C:\a\b`、`C:/a/b`、`/c:/Users/...`、`%USERPROFILE%\pics`、UNC `\\server\share`、`~`
- **macOS / Linux**：`/Users/me/Pictures`、`~/Pictures`、`$HOME/Pictures`、`file:///Users/...`
- **通用**：自动去掉资源管理器 / Finder 复制时带的引号，`\ ` 转义空格还原，末尾斜杠去掉，`.`/`..` 归一化；相对路径被拒绝并给出提示。

错误会给出具体原因：目录不存在 / 是文件不是目录 / 没有权限 / 相对路径 / 目录里没有图片。

## HTTP 路由

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/dsh-wallpaper/manifest` | 当天信息 + `files[]` |
| GET | `/dsh-wallpaper/image/<name>` | 原图字节 |
| POST | `/dsh-wallpaper/directory` | 采纳新目录（校验 + 立即生效 + 持久化 + 返回新 manifest） |
| POST | `/dsh-wallpaper/resolve` | 只校验不采纳，返回 `{ ok, error, directory, count }` |

写入路由带 Origin 同源校验；非 POST 返回 405，跨站返回 403。

> **实现注意**：`webserver` 的 `resource` 路由**只转发 GET/HEAD**（POST 会先被 405 拦掉）。所以写入路由必须注册为 `kind: 'exact'` + `handler`（原生 node:http 处理器），不能用 `resource` 返回 `Response` 的写法。

## 实现要点

- 照片写在 `body` 的 `background-image`，通过 `ctx.theme.overrideTokens()` 把 `--dsw-alias-bg-base`、`--dsw-specific-sidebar-fill` 覆盖成 `color-mix(..., transparent)`，只让"基础表面"半透明，菜单 / 输入框仍用不透明层级 token。
- 裁剪锚点按宽高比按 URL 记录：竖图 `50% 100%`，其余 `center`；同时写入 `body` 与设置页预览卡，预览与真实背景一致。
- 不透明度按"当前图片文件名"查表，未命中才用全局默认；表上限 64 条。
- 轮播与切换由 Host 直接读盘提供图片，浏览器不接触本地路径。
- 全部样式由插件自己的 `<style data-plugin="...">` 注入，卸载 / 热更新时随插件清理。

## 开发

```bash
# 用模板重新生成 client.js（会把 assets/wallpaper.jpg 内嵌为默认图）
node tools/embed-default.mjs

# 路径解析回归（Windows / macOS 两套分支，20 个用例）
node tools/check-paths.mjs

# 起 DSH 后直接打路由（port 用你的 GUI 端口）
node tools/probe-routes.mjs <port>
node tools/probe-switch.mjs <port>
```

- `client.template.js` — 客户端源码模板（默认图占位符）
- `client.js` — 构建产物：模板 + 内嵌默认图，真正被加载的 bundle
- `index.js` — Host 半：目录扫描、轮播、图片路由、目录写入与持久化、路径解析
- `tools/make_wallpaper.py` — 生成兜底壁纸的脚本（Pillow + numpy，确定性随机种子）

## 已知限制

- 目录里的原图按原样返回（不压缩），高分辨率照片首次加载稍慢；缩略图条直接缩放原图绘制。
- 手动切换是浏览器本地状态，刷新页面或跨天后回到每日轮播。
- 半透明底色按内置 light/dark 调色板推导；第三方注册主题按内置明暗色近似。
- 不透明度低于约 25% 时文字对比度会下降（尤其深色照片配浅色主题）。

## License

[MIT](LICENSE)
