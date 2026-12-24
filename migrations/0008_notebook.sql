ALTER TABLE snippets ADD COLUMN category TEXT NOT NULL DEFAULT 'note' CHECK(category IN ('note','idea','research','cut'));
ALTER TABLE snippets ADD COLUMN source TEXT NOT NULL DEFAULT '' CHECK(length(source) <= 2048);
ALTER TABLE snippets ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1));
