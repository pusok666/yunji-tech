# 邀请制生产部署（单机）
2026-10-11：Compose解析与bash语法已验证；本机Docker引擎未运行，容器集成结果尚待CI。未配置域名/真实SMTP，未公网发布。

## 安装与密钥
Linux安装Docker Engine/Compose与age，确认磁盘足够。检出审核过的发布SHA。复制 deploy/.env.example 为 deploy/.env，chmod 600，填入变量。
APP_DOMAIN只填域名，不能包含协议或路径；DB_PASSWORD与ADMIN_DB_PASSWORD采用独立32位以上随机十六进制，避免连接串转义问题。INVITE_CODE随机至少16位。SMTP须真实认证发信域名。
仅开放80/443；SSH仅允许管理员来源。不要公开4100或5432。PostgreSQL管理员与应用yunji角色分开，应用非超级用户；首次初始化脚本仅空卷执行，改环境变量不会修改已有数据库密码。
生产文件和age私钥不提交、不打包镜像。镜像上线前记录实际digest，标签不可自动追踪最新发布。

## 启动
docker compose --env-file deploy/.env -f deploy/compose.yaml config --quiet
docker compose --env-file deploy/.env -f deploy/compose.yaml build app
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d
docker compose --env-file deploy/.env -f deploy/compose.yaml ps
Caddy按域名自动申请/续期ACME证书，需DNS及80/443真实可达。前后端同域，TRUST_PROXY=1仅适用于此代理且内部端口不对外开放。数据库内部网络隔离；应用保留外发网络用于SMTP。

## 备份与恢复
在管理员机器生成age身份，私钥必须另存安全离线位置，遗失私钥将无法恢复。服务器仅保存公开recipient。
AGE_RECIPIENT=公开接收者 bash scripts/pilot-backup.sh
脚本pipefail拒绝半笔备份，临时文件成功后才改名，加密文件附SHA256。本机backups只是中转，不是独立备份。
另行配置上传到独立存储，每日执行；未完成上传/失败告警/保留周期前不能称自动云备份。建议7日+4周只是初始政策，以实测大小与账单为准。脚本不自动删除。
AGE_IDENTITY_FILE=/安全路径/私钥 bash scripts/pilot-restore-test.sh backups/文件.dump.age yunji_restore_test_20261011
只允许指定前缀新测试库，已有目标库会失败，绝不drop或覆盖生产。恢复失败留下测试库便于诊断；复查业务余额、库存及账号状态后由管理员决定处理，不能只看表名就宣称恢复完整。私钥只在恢复机器配置。

## 健康与费用
YUNJI_HEALTH_URL=https://域名/api/health bash scripts/pilot-health.sh
失败退出码供调度器使用。df仅展示磁盘，尚无通知发送或阈值执行；上线要配置磁盘75%预警、85%升级处理及外部HTTP探测。告警不等于费用硬上限，不自动购买服务。
日志每容器10MiB*3，数据库/备份空间还须监控。每日备份不等于实时恢复；故障可能损失近一天写入。单机不能承诺高可用。

## 发布与回退
1. 记录镜像digest、GitSHA、迁移版本；维护窗口停止app写入（保留db）。
2. 制作加密整库备份并在独立测试库验证。应用启动会执行迁移，不能多版本并行。
3. 切换明确版本镜像，启动app，检查健康、登录和核心业务。
4. 数据迁移后不可盲目切旧镜像；004允许NULL响应，旧版不兼容。先停写，判断兼容应用或新库恢复方案，并明确迁移后新增数据如何处理。
禁止 docker compose down -v；持久卷不会代替备份。

## 首轮试用
仅邀请码开放。先用脱敏数据，告知测试版限制、反馈渠道、数据导出方式；保持原有记录作核对。平台不自动读取微信、不自动扣库存、不识别扫码支付。试用者联系方式不公开。收费、团队权限、LLM并非此次部署前提。

## 未完成门槛
CI容器构建/初始化实测、真实SMTP、证书/外网、多设备、独立备份上传与恢复、通知实际收到、主机磁盘与回退演练。配置文件存在不代表这些验收已经完成。

## 定时执行模板
提供deploy/systemd中的service/timer，默认项目路径/opt/yunji，需要按实际安装路径调整。将.env.example内容填入/etc/yunji对应文件并chmod600；复制unit到/etc/systemd/system，systemctl daemon-reload，再enable --now相应timer。备份每日服务器当地03:00并补跑错过执行；探测每5分钟，磁盘默认75%返回失败。用systemctl list-timers及journalctl检查。先手动运行验收，再启用定时器。失败记录在journal中，尚未配置OnFailure通知；同机探测不能替代外部探测。定时器仅生成本地加密备份，必须另配独立上传。模板未在Windows安装systemd，不声称线上调度或通知已验收。
