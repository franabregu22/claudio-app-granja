-- 0163 — Proveedores: rubro, varios contactos e historial de cambios (owner 2026-12-15)
--
-- Owner: «una lista de proveedores más completa: CUIT, proveedor de qué, posibilidad de cargar varios contactos, rol de cada uno;
-- bien simple y eficiente» y «que esté la posibilidad de actualizarlos y que quede qué y cuándo se actualizó, como todo».
-- Decisiones: rubro en texto libre (la pantalla sugiere los ya usados); cada contacto lleva nombre, rol (lista + «Otro» libre) y
-- teléfono.
--
--   · suppliers.rubro — «proveedor de qué» (opcional, hasta 80 caracteres). La columna `contacto` de 0001 queda (sin uso en pantalla).
--   · supplier_contact — los contactos de cada proveedor (ADMIN lee, agrega, cambia y quita; RLS).
--   · supplier_audit() — trigger AFTER INSERT / UPDATE / DELETE en suppliers y supplier_contact: cada cambio real queda en audit_events
--     (antes / después, quién, cuándo). Un UPDATE que no cambia nada (aparte de updated_at) no se anota.

ALTER TABLE suppliers ADD COLUMN rubro TEXT CHECK (rubro IS NULL OR length(btrim(rubro)) BETWEEN 1 AND 80);

CREATE TABLE supplier_contact (
  id           UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id  UUID         NOT NULL REFERENCES suppliers(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  nombre       VARCHAR(120) NOT NULL CHECK (length(btrim(nombre)) > 0),
  rol          VARCHAR(60)  CHECK (rol IS NULL OR length(btrim(rol)) > 0),
  telefono     VARCHAR(40)  CHECK (telefono IS NULL OR length(btrim(telefono)) > 0),
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX idx_supplier_contact_supplier ON supplier_contact (supplier_id);

ALTER TABLE supplier_contact ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE supplier_contact FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE supplier_contact TO authenticated;
CREATE POLICY supplier_contact_admin_select ON supplier_contact FOR SELECT USING (current_app_role() = 'ADMIN');
CREATE POLICY supplier_contact_admin_insert ON supplier_contact FOR INSERT WITH CHECK (current_app_role() = 'ADMIN');
CREATE POLICY supplier_contact_admin_update ON supplier_contact FOR UPDATE USING (current_app_role() = 'ADMIN') WITH CHECK (current_app_role() = 'ADMIN');
CREATE POLICY supplier_contact_admin_delete ON supplier_contact FOR DELETE USING (current_app_role() = 'ADMIN');

CREATE FUNCTION supplier_audit() RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_old JSONB := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) - 'updated_at' END;
  v_new JSONB := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) - 'updated_at' END;
BEGIN
  IF TG_OP = 'UPDATE' AND v_old = v_new THEN RETURN NEW; END IF;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES (TG_TABLE_NAME, COALESCE(v_new, v_old) ->> 'id', CASE TG_OP WHEN 'INSERT' THEN 'CREATE' WHEN 'UPDATE' THEN 'UPDATE' ELSE 'DELETE' END,
          v_old, v_new, 'proveedores (0163)', auth.uid());
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION supplier_audit() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_suppliers_audit AFTER INSERT OR UPDATE OR DELETE ON suppliers FOR EACH ROW EXECUTE FUNCTION supplier_audit();
CREATE TRIGGER trg_supplier_contact_audit AFTER INSERT OR UPDATE OR DELETE ON supplier_contact FOR EACH ROW EXECUTE FUNCTION supplier_audit();
