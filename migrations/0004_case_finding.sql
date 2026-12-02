-- Ampliar casos sin alterar pérdidas ni fotografías existentes.
ALTER TABLE animal_case DROP CONSTRAINT animal_case_kind_check;
ALTER TABLE animal_case ADD CONSTRAINT animal_case_kind_check CHECK (kind IN ('loss', 'finding'));
