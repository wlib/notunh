ALTER TABLE `state` ADD `items` text;
-- A row as before has no marks, and is read as a list written whole at its stamp (src/shared/sync.mts). The Worker
-- before, still running between this and the deploy, writes a row's value and stamp but not its marks, which may then
-- disagree with its value: each item is read as the value has it, there or not, so nothing needs to be dropped after
