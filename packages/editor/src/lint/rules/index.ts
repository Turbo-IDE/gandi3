/**
 * 规则清单。数组顺序就是面板里的显示优先级：同一个角色下按这个顺序排。
 */
import type {LintRule} from '../types';
import {undefinedVariables} from './undefinedVariables';
import {missingProcedures} from './missingProcedures';
import {missingExtensions} from './missingExtensions';
import {missingAssets} from './missingAssets';
import {broadcasts} from './broadcasts';
import {noHat} from './noHat';
import {duplicateNames} from './duplicateNames';
import {uncalledProcedures} from './uncalledProcedures';
import {unusedAssets} from './unusedAssets';
import {loopExit} from './loopExit';

export const RULES: LintRule[] = [
    undefinedVariables,
    missingProcedures,
    missingExtensions,
    missingAssets,
    broadcasts,
    noHat,
    duplicateNames,
    uncalledProcedures,
    loopExit,
    unusedAssets
];

export const ruleById = (id: string): LintRule | undefined => RULES.find(r => r.id === id);
