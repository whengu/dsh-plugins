# 废弃说明

这份文件是 2026-11-29 一次需求误读的产物：把用户说的“插件的模型配置”误解成了“会话级模型配置”，因此全文研究的是会话模型选择链路（provider/model/reasoning、`session.selectModel`、`model/selection` 等），与实际需求无关。

用户已明确纠正：

- 「我要的是插件的模型配置!!」
- 「就是 看图插件啊!!」——指自研 `dsh-read-img`。

正确报告见 [read-img-model-config-gui-feasibility.md](read-img-model-config-gui-feasibility.md)。本文件保留仅为留痕，不要再依据它做实现决策。
