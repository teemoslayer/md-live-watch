// 模拟 Agent 连续修改文档：node demo/simulate-agent.js  （每 5 秒改一轮，共 3 轮）
const fs = require('fs');
const path = require('path');
const f = path.join(__dirname, '需求示例-改动方案.md');

const v1 = `# 需求示例：合同台账新增「归口管理部门」

## 一、背景
合同台账需要按归口管理部门筛选和导出，当前只有「合同部门」。

## 二、改动点

### 1. 查询条件
在筛选区新增下拉框 \`manage_dept\`，数据源复用科室字典。

### 2. 表格新增列

\`\`\`json
{
  "prop": "manage_dept",
  "label": "合同归口管理部门",
  "align": "left",
  "sortable": false
}
\`\`\`

### 3. 后端 SQL

\`\`\`sql
SELECT c.contract_no, c.contract_dept
FROM om_contract c
WHERE c.hbdwbh = #{hbdwbh}
\`\`\`

## 三、风险
暂无。
`;

const rounds = [
  s => s.replace('数据源复用科室字典。', '数据源复用科室字典，**仅显示启用状态的科室**，支持多选。')
        .replace('"sortable": false', '"sortable": true,\n  "excelFilter": true,\n  "minWidth": "160"'),
  s => s.replace('SELECT c.contract_no, c.contract_dept', 'SELECT c.contract_no, c.contract_dept,\n       d.dept_name AS manage_dept_name')
        .replace('FROM om_contract c', 'FROM om_contract c\nLEFT JOIN sys_dept d ON d.dept_code = c.manage_dept AND d.hbdwbh = c.hbdwbh')
        .replace('## 三、风险', '### 4. 导出\n导出 Excel 时同步输出「归口管理部门」列，取 `manage_dept_name`。\n\n## 三、风险'),
  s => s.replace('暂无。', '- 历史数据 `manage_dept` 为空，需要先跑一次回填脚本。\n- 下拉框多选时注意 SQL 用 `IN`，避免拼接注入。')
        .replace('合同台账需要按归口管理部门筛选和导出，当前只有「合同部门」。\n', ''),
];

fs.writeFileSync(f, v1);
console.log('已写入 v1：', f);
let i = 0;
const t = setInterval(() => {
  const s = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, rounds[i](s));
  console.log(`第 ${i + 1} 轮修改完成`);
  if (++i >= rounds.length) clearInterval(t);
}, 5000);
