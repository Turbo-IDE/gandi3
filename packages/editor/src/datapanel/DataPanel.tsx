/**
 * 「数据」面板：作品运行时的数据一处看、一处改。停靠面板，默认和工作区、资源在同一组页签里。
 *
 * 实现在 v2/：工具栏（变量 / 克隆体 / 广播三页、搜索、筛选、快照、视图）、表格 / 卡片 / 多栏
 * 三种排版、停靠在右边或下面的检查器、改名和批量操作。这里只是面板注册（App.tsx）认的入口。
 *
 * 这一层下面的几块仍在用：model（名单）、source（读写值）、store（选中、钉住、搜索词）、
 * Detail（列表 / 克隆体 / 传感值的正文）、ListText / ListTable / JsonTree、refs、tick。
 * 老的左栏 VarList 只剩 `groupTitle` 还被引用。
 */
import DataPanel2 from './v2/DataPanel2';

export default DataPanel2;
