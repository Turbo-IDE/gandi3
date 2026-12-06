# 译名对照 · Tiếng Việt (GLOSSARY.vi)

Bảng thuật ngữ chuẩn khi dịch Gandi IDE sang tiếng Việt. Dịch theo `en.json` là chính,
đối chiếu key tiếng Trung + bảng này cho thuật ngữ Gandi/Scratch.

## Quy tắc
0. **Bám Scratch**: dùng đúng thuật ngữ Scratch tiếng Việt chính thức (Sprite = Nhân vật...).
1. **Ngắn**:文案 UI ưu tiên ngắn; nút/nhãn không thêm dấu chấm cuối.
2. **Nhất quán**: một key tiếng Trung → một cách dịch xuyên suốt (trừ khi có context `_`).
3. **Giữ placeholder** nguyên vẹn (`{name}`, `{n, plural, ...}`, `{n, number}`); tiếng Việt chỉ cần nhánh `other {# ...}`.
4. **Giữ key có context** (EOT `\u0004`); value chỉ là phần dịch.
5. Ký hiệu: ✅ = đã có trong `vi.json` (chốt); 🆕 = đề xuất, cần duyệt.

## Thuật ngữ Scratch
| 中文 | English | Tiếng Việt | |
|:--|:--|:--|:--|
| 角色 | Sprite | Nhân vật | ✅ |
| 舞台 | Stage | Sân khấu | ✅ |
| 背景 | Backdrop | Phông nền | ✅ |
| 造型 | Costume | Trang phục | ✅ |
| 声音 | Sound | Âm thanh | ✅ |
| 积木 | Block | Khối | 🆕 |
| 积木栏 | Block Palette | Bảng khối lệnh | đã sửa |
| 工作区 | Code Area | Vùng viết mã | đã sửa |
| 脚本 | Script | Script | ✅ |
| 自制积木 | My Blocks | Khối của tôi | 🆕 |
| 变量 | Variable | Biến | 🆕 |
| 列表 | List | Danh sách | 🆕 |
| 克隆体 | Clone | Bản sao | ✅ |
| 广播 | Broadcast | Phát sóng | 🆕 |
| 旋转方式 | Rotation Style | Kiểu xoay | s |
| 绿旗 | Green Flag | Cờ xanh | 🆕 |
| 书包 | Backpack | Ba lô | ✅ |
| 画笔 | Pen | Bút | 🆕 |
| 矢量图 / 位图 | Vector / Bitmap | Vector / Bitmap | 🆕 |
| 普通积木 / 返回值 / 布尔 | Stack / Reporter / Boolean | Khối lệnh thường / Khối Reporter / Khối Boolean | 🆕 |
| 常用（置顶分类） | Favorites | Yêu thích | 🆕 |

## Thuật ngữ Gandi
| 中文 | English | Tiếng Việt | |
|:--|:--|:--|:--|
| 场景 | Scene | Không gian cảnh | sửa |
| 资源库 | Assets | Assets (giữ tên panel) | 🆕 |
| 素材库 | Library | Thư viện tài nguyên | ✅ |
| 资源 | Assets | Tài nguyên | ✅ |
| 面板 | Panel | Bảng điều khiển | đã sửa |
| 停靠 / 布局 | Dock / Layout | Neo / Bố cục | ✅ |
| 浮窗 | Floating panel | Cửa sổ nổi | đã sửa |
| 主题工作室 | Theme Studio | Xưởng giao diện | sửa |
| 装配 | Rig | Khung xương | sửa |
| 物体 | Object | Vật thể | 🆕 |
| 调试 | Debugger | Gỡ lỗi | ✅ |
| 快速造句 | Quick Add | Thêm nhanh | ✅ |
| 编曲台 | Arranger | Trình biên khúc | 🆕 |
| 卷帘 | Piano Roll | Bảng nốt piano | sửa |
| 演奏曲线 | Automation | Đường biểu diễn | 🆕 |
| 片段 | Region | Đoạn | 🆕 |
| 音色 | Instrument | Âm sắc | 🆕 |
| 音色库 | Soundfont | Thư viện âm sắc | 🆕 |
| 积木页 | Code Page | Trang khối | ✅ |
| 积木堆（C 口） | Block Stack | Khối xếp | 🆕 |
| 作用域三档 | Global / This Scene / This Sprite | Toàn cục / Trong Không gian cảnh này / Nhân vật này | 🆕 |
| 选框（位图选区） | Marquee | Vùng chọn | sửa |
| 节点（工具） | Node | Nút | 🆕 |
| 补间 / 缓动 | Tween / Easing | Chuyển động mượt / Độ mượt | 🆕 |
| 洋葱皮 | Onion skin | Vỏ hành | 🆕 |
| 编组 / 蒙版组 / 复合路径 | Group / Clip Group / Compound Path | Nhóm / Nhóm lồng khung / Đường ghép | 🆕 |
| 布尔运算 | Union / Subtract / Intersect / Exclude | Hợp / Trừ / Giao / Loại | 🆕 |
| 路径查找器 | Divide / Trim / Crop / Minus Back | Chia / Cắt / Xén / Trừ nền | 🆕 |

## Dễ dịch sai
| 中文 | Đúng | Sai | Ghi chú |
|:--|:--|:--|:--|
| 关闭（对话框） | Đóng | Tắt | dùng context `_` |
| 关闭（开关） | Tắt | Đóng | dùng context `_` |
| 打开（文件） | Mở | Bật | dùng context `_` |
| 打开（开关） | Bật | Mở | dùng context `_` |
| 导出 / 导入 | Xuất / Nhập | Output / Load | |
| 撤销 / 重做 | Hoàn tác / Làm lại | | |