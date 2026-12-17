# I1c · Fleet 插件入口与打包

已连接 U2 看板、U3 详情和事件订阅，读取 I1b 受权会话和原生问题，注册 Fleet 应用并保留任务、页签和 Session 深链。IIFE 复用宿主 React 与 JSX Runtime，样式限于插件区域。构建命令 `npm run build:web` 在 Teamwork 包目录生成 `dist/teamwork.js`。本地开发 manifest 读取同目录 plugin.json，发布仍使用既有上传。此次仅交付构建入口，未运行构建或上传，Claude 负责验证。
