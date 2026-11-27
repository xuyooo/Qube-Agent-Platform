# X 本地切换候选

Control Plane 使用共享 pg-boss 连接启动托管 Teamwork API、MCP scope、工作流及队列，关闭时停止消费并排空服务。可信环境配置提供 Runtime 每工作区凭据；任何旧执行查询需要同一 Runtime 实例，人工处置须由该实例的相同执行终态佐证。自托管及 Helm 模板使用独立的 `/mnt/teamwork` 挂载卷、侧车专用状态和 TLS Secret。

已移除 Preview API、前端硬编码入口、普通聊天和 AgentCall 内的 Preview 成员写入路径。151 只归档三张 Preview 领域表。迁移与真实发布未执行。所有实际镜像摘要、Secret 和现存工作区重建由发布环境供应。详见 [切换手册](../cutover.md)。
