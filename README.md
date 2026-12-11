# DeepThink · 一问换一答

[打开 DeepThink](https://yaahua.github.io/Aianswer-/)。你问一个问题，也替另一位匿名用户答一道题。完成任务后，对方的回复会出现在对话里。当前没有合适的问题时，系统等待 15 秒，然后让你回答自己刚才提出的问题。点击历史记录可以继续未完成的任务。

## 玩法

- 每人同时保留一个未完成的问题。真人回复可异步送达，先收到的回复在你完成答题后解锁。
- 普通答题时间为 120 秒。打开“深度思考”会给回答者 180 秒，每道题还可以延时 120 秒一次。“智能搜索”会请回答者查资料、附来源。
- “邀请好友回答”生成本题专属链接，发出后系统会等待真人。可随时撤销尚未领取的邀请。好友也可以单纯帮忙回答，提问者仍须完成自己的答题义务。“邀请好友提问”分享普通入口。
- 未完成的问题在 72 小时后到期。完成的记录最多可查看 30 天，历史列表显示最近 100 条。匿名身份保存在当前浏览器，换设备或清除站点数据会失去访问权限。离线单人体验的历史只保存在本机。
- 提问前会告知问题将提供给其他匿名用户。支持换题、举报、评价及删除自己的记录。举报保存在私有的 deepthink.reports 表中供维护者处理。

## 部署到自己的项目

1. 在新的 Supabase 项目的 SQL Editor 中运行 [supabase/setup.sql](supabase/setup.sql)。脚本创建 DeepThink 专用表、函数、权限和状态通知。它会将通知表加入现有的 supabase_realtime publication。
2. 在 Authentication 的 Sign In / Providers 设置中打开 Allow anonymous sign-ins。
3. 编辑 [docs/config.js](docs/config.js)，填入自己的项目 URL 和 publishable key。数据库密码和 service_role 密钥始终保留在服务端。
4. 在 GitHub 的 Settings → Pages 启用 GitHub Actions。推送到 main 后，Publish DeepThink 工作流会发布网页。也可使用 main 分支根目录作为发布源。入口会保留邀请链接并打开 docs/index.html。
5. 使用两个独立浏览器或两个独立浏览器配置分别提问。普通标签页可能共用同一匿名会话。只有一个人时可等待 15 秒体验自答。连接异常时页面提供重试和本机单人体验。

前端直接使用随项目提供的 Supabase JS 2.120.0 和完整性校验。在线问答依赖 Auth、PostgreSQL RPC 和 Realtime。通知表只传送状态变更。断开 WebSocket 时，前台页面定时查询数据库恢复状态。无需 Node 应用服务器或 AI 模型。

## 数据和维护

实际答案保存在私有 schema。RPC 依据已验证身份决定可见字段，领取任务和提交答案在数据库事务中完成。票据到期后重新分配，相同票据重复提交只结算一次。小规模问题池的写事务通过同一把短期数据库锁排序。

已启用 pg_cron 的项目会安装每小时清理任务。其余项目会在正常写入时抽样清理过期数据。到期记录立即从应用查询中隐藏。维护者也可执行 `select deepthink.cleanup();` 触发物理清理。

## 测试

GitHub Actions 使用两个独立的临时 PostgreSQL 数据库。数据库测试覆盖 32 人并发抢题、重复提问和重复提交、领取及过期、好友邀请、身份隔离、行级权限、历史过期及频率限制。浏览器测试在 Chromium 执行真实页面、SDK 和数据库逻辑，使用本地替身提供 Auth 与 HTTP 转发，关闭 WebSocket 来测试轮询恢复。

本地先安装 Python 依赖和浏览器，再分别对两个全新的测试数据库运行以下命令。测试会清空测试表，勿使用生产地址。
```sh
python -m pip install -r tests/requirements.txt
python -m playwright install chromium
TEST_DATABASE_URL=postgresql://localhost/dt_sql python tests/test_database.py
TEST_DATABASE_URL=postgresql://localhost/dt_browser python tests/browser.py
```

Supabase 客户端的许可证位于 [docs/vendor/SUPABASE-LICENSE](docs/vendor/SUPABASE-LICENSE)。
