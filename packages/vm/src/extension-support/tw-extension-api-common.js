const ArgumentType = require('./argument-type');
const BlockType = require('./block-type');
const TargetType = require('./target-type');
const Cast = require('../util/cast');
const {expandedSlots, expandedValues} = require('./expandable-blocks');

const Scratch = {
    ArgumentType,
    BlockType,
    TargetType,
    Cast,
    // 可扩展参数段的运行时帮手，见 expandable-blocks.js。
    expandedSlots,
    expandedValues
};

module.exports = Scratch;
