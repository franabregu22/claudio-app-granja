-- ============================================================================
-- TARGET V1 — 0161 CLASIFICACIÓN «CACHADOS»                                                (owner decision 2026-12-15)
--
--   «Además de descarte debe haber una categoría de cachados: son huevos rotos pero que se pueden usar todavía.»
--   1. classification_grade gains Cachados (active). The frozen Part 14 list of 0008 grows by owner decision; Descarte stays for the
--      eggs broken completely (ADR-014 / D-CLS-6: Rotos merged into Descarte, unchanged).
--   2. classification_unit_factor (0160 body): Cachados has no weight grade, like Descarte / Sucios / Rotos — counted in units on the
--      screen, outside «Clasificados». classification_unit_eggs is unchanged (a maple of Cachados would hold 30).
--   No table, no function, no definer.
-- ============================================================================

INSERT INTO classification_grade (nombre) VALUES ('Cachados');

CREATE OR REPLACE VIEW classification_unit_factor
WITH (security_invoker = true)
AS
SELECT g.id                                           AS classification_grade_id,
       g.nombre,
       g.activo,
       g.nombre NOT IN ('Cachados', 'Descarte', 'Sucios', 'Rotos') AS con_peso,   -- [0161] Cachados
       classification_unit_eggs(g.nombre, 'MAPLE')    AS huevos_por_maple,
       classification_unit_eggs(g.nombre, 'CAJA')     AS huevos_por_caja
  FROM classification_grade g;
