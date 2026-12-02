'use strict';

goog.provide('Blockly.ProcedureMap');

// goog.require('Blockly.Events.VarDelete');
// goog.require('Blockly.Events.VarRename');
// goog.require('Blockly.VariableModel');
Blockly.ProcedureMap = function(workspace) {
  this.procedureMap_ = {};
  this.workspace = workspace;
};

Blockly.ProcedureMap.prototype.clear = function() {
  this.procedureMap_ = new Object(null);
};

Blockly.ProcedureMap.prototype.createProcedureMutation = function(mutation) {
  var proccode = mutation.getAttribute('proccode');
  if (proccode) {
    this.procedureMap_[proccode] = mutation;
  }
};

/**
 * 从表里去掉一个全局积木。
 *
 * 改名是「去掉旧的、放进新的」：这张表按 proccode 索引，只放不删的话改过名的积木
 * 会在积木栏里留下一条再也没有定义的旧记录。
 * @param {string} proccode 要去掉的那条的 proccode。
 */
Blockly.ProcedureMap.prototype.deleteProcedureMutation = function(proccode) {
  delete this.procedureMap_[proccode];
};

Blockly.ProcedureMap.prototype.getAllProcedureMutations = function() {
  return Object.values(this.procedureMap_);
};

Blockly.ProcedureMap.prototype.getProcedureMutationByProccode = function(proccode) {
  return this.procedureMap_[proccode];
};
