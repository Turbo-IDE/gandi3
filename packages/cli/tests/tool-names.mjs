/** The exact shared tool contract: adding, removing or renaming a tool must be registered here, on purpose. */
export const EXPECTED_TOOL_NAMES = ['add_extension', 'apply_patch', 'arrange', 'assert', 'begin_turn', 'cancel_operation', 'changes_since',
    'check', 'delete_restore_points', 'edit_file', 'export_project', 'find_files', 'get_blocks_help', 'get_extension_blocks', 'get_guide', 'get_overview',
    'get_project_settings', 'list_extension_sources', 'list_extensions', 'list_files', 'list_restore_points', 'list_scenes', 'list_turns',
    'lookup_extension', 'operation_status', 'preview_edit', 'project_outline', 'read_file', 'read_logs', 'read_state', 'restore', 'run',
    'run_sandbox_js', 'run_test_suite', 'runner_close', 'runner_reload', 'runner_status', 'save_restore_point', 'scene_edit', 'scene_runtime',
    'search_files', 'set_project_settings', 'undo_turn', 'validate_test_suite', 'view', 'write_file', 'write_files'].sort();
export const assertExactToolNames = (assert, toolDescriptors) =>
    assert.deepEqual(toolDescriptors.map(item => item.name).sort(), EXPECTED_TOOL_NAMES,
        'the tool contract changed: register the new/removed tool in tests/tool-names.mjs');
