// 新建的变量/列表/广播要声明；项目里已有的直接按名字写，不用声明
const score = stage.variable("score", 0);          // 全局变量
const hp    = sprite.variable("hp", 100);          // 当前角色的变量
const log   = sprite.list("log", []);              // 列表
const i     = sprite.variable("i", 0);             // for 的循环变量也要是已有/已声明的变量
const start = broadcast("游戏开始");

when.flagclicked(() => {
    score = 0;
    for (let i = 1; i <= 5; i++) {                 // 起点只能是 1，是「对于每个 i（1 到 n）」
        log.push(i * 2);                           // 列表下标从 1 数起
        if (i % 2 == 0 && !sensing.mousedown()) {
            score += 1;
        } else if (i > 3) {
            looks.say(`第 ${i} 个`);               // 模板字符串 = 连接
        } else {
            score--;
        }
    }
    repeat(3, () => { motion.movesteps(10); });
    while (score < 10) { score += 2; wait(0.1); }
    event.broadcast(start);
});

// 自制积木：形参依次对应 %n / %s
define("伤害 %n", (n) => {
    hp -= n;
    if (hp <= 0) { stop("all"); }
});
