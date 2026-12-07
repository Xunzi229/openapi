# OpenApi

按系统整理 HTTP 接口。一个系统下面是按「方法 + 路径」归好的接口，每条用例是一个独立的文本代码框。

设计见 [docs/设计.md](docs/设计.md)。

## 开发

```bash
npm install
npm run tauri dev
```

## 打包

```bash
npm run tauri build
```

同一套 Rust + Tauri 2 代码可以打成 macOS、Windows、Linux 桌面应用。

## 数据

记录在本机应用数据目录的 `library.db`，不上传。导入按钮选择原来的 Markdown 目录即可。

## 平台节点

点击系统页面右侧的「平台节点」展开或收起当前系统的节点面板。上下拖动标签可调整位置，重启后保留。首次填写 OnePaaS Host 和 Access Token 后，两者保存在本机，所有系统共用，重启后无需再次填写，也不随接口库备份。后续可在「设置 → OnePaaS 全局配置」修改。系统名称作为服务 code；分区按 OnePaaS 返回的环境分组展示。选择分区后，可复制单个 Pod IP，也可复制该分区全部 IP（每行一个）。

仅展开节点面板时查询环境树，选中分区时才查询 Pod。同一服务的所有接口共享 5 分钟查询缓存，更换配置后缓存失效。
