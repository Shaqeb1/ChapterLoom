ALTER TABLE scenes ADD COLUMN status TEXT NOT NULL DEFAULT 'drafting' CHECK (status IN ('outline','drafting','revision','locked'));
ALTER TABLE scenes ADD COLUMN color_tag TEXT;
