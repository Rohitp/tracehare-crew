-- The vector index took most of the database's space (570 of 656 MB for 7,000 exchanges), and comparing a question with
-- every exchange directly is both faster at this size and exact. The space is given back by compact() during a scan.
DROP INDEX IF EXISTS chunks_vec;
