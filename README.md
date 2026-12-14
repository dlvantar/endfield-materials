# Endfield Materials / 终末地建材供应

独立的建材采购站点，沿用 Endfield Settlement Bank 的工业终端视觉与 Supabase 技术方案。

## 功能

- 10 种建材价格目录（价格来自 `新建文本文档.md`，单位 DC / 件）
- 数量选择与采购单试算
- Discord / PrUn 中文论坛双登录（复用现有 Supabase Auth 与 Fluxer Edge Functions）
- Supabase 采购单写入：服务端校验材料、数量、价格与身份
- 采购单列表（仅当前账户）
- 动态密钥管理端（32 位密钥，120 秒轮换，复用现有 keygen）
- 邮件通知（复用 `email_settings` / Resend）

## 数据库

执行 [supabase-materials.sql](<supabase-materials.sql>)：

```powershell
npx supabase@latest db push --remote --yes
```

或者粘贴到 Supabase SQL Editor。会创建：

- `materials`：10 个建材与单价
- `material_orders`：采购单、身份快照与状态
- `prepare_material_order()`：服务端校验料号、数量、价格
- `notify_material_order_email()`：新采购单邮件

## 登录配置

1. Supabase Auth → URL Configuration → Redirect URLs 增加：

```text
https://dlvantar.github.io/endfield-materials/**
```

2. Fluxer Edge Functions 已允许 `/endfield-materials/` 作为返回路径；SITE_URL 仍默认银行站，但采购站的 `return_to` 被允许。
3. 管理端仍使用 `EndfieldKeygen-Secure` 生成的当前周期 32 位密钥。

## 部署

站点目录：`G:\dsh-main\endfield-materials`

目标仓库：

```text
https://github.com/dlvantar/endfield-materials
```

GitHub Pages 地址：

```text
https://dlvantar.github.io/endfield-materials/
```

## 价格

| 料号 | DC / 件 |
| --- | ---: |
| BBH | 4,500 |
| BDE | 4,000 |
| BSE | 2,800 |
| LBH | 5,500 |
| LDE | 12,200 |
| LSE | 11,500 |
| LTA | 4,600 |
| AEF | 6,000 |
| TRU | 600 |
| MHL | 4,800 |

> 演示价格与订单数据均为虚构，不构成真实商品销售或支付承诺。


## 账户复用

银行站和建材站共用同一个 Supabase 项目、Supabase Auth 会话和 `identity_links`：

- 同一 Discord 身份在两个站点登录都指向同一个 `auth.users`。
- 同一 Fluxer 身份先按 `identity_links(provider, provider_user_id)` 查找；找不到时再按 `profiles.fluxer_id` 查找；两者都找不到才创建新用户。
- 两个站点同在 `dlvantar.github.io` 源下，已登录会话可直接复用。
- 不同登录方式不会按用户名或邮箱自动合并，必须显式绑定。

管理端已合并到银行站管理端：`deposit-admin.html?view=materials`。


## English page

- `index-en.html` mirrors the storefront in English.
- English pages show only Discord login. Fluxer / PrUn forum login buttons are hidden.
- Direct `EFB_AUTH.signInFluxer()` calls and English-page Fluxer callbacks are blocked in the browser.
- Chinese pages retain the Discord + PrUn forum dual login.
