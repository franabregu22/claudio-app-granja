-- ============================================================================
-- TARGET V1 — 0153 FERIA V2: CARGA, ENCARGADA, MERMA, PROMOS Y CIERRE POR STOCK + FILTRO POR FECHA DE PAGO (owner 2026-12-08)
--
--   Spec docs/superpowers/specs/2026-12-08-feria-v2-design.md. Replaces the ADR-016 summarized closing for NEW ferias; every earlier
--   session / closing stays readable (sales_session_closing, RPC 51 / 52 and the legacy detailed RPCs are untouched).
--   1. Role FERIA («Encargado feria»): new rol_type value. It executes only the feria RPCs below and reads through feria_detalle /
--      feria_sesiones (no RLS on any other table is opened). feria_alta_encargada / feria_baja_encargada (ADMIN) manage the profile of
--      a user the owner created in Supabase Auth.
--   2. sales_session.feria_v2 marks a V2 feria. Tables: feria_item (load + feria price per product), feria_promo / feria_promo_item /
--      feria_promo_uso, feria_merma, feria_gasto, feria_venta / feria_venta_linea (sales to registered clients), feria_novedad,
--      feria_cierre (one VIGENTE per session; the closing's numbers as a snapshot) and feria_cierre_efecto (what the closing wrote, so
--      feria_reabrir can compensate it). Everything the encargada loads is a declaration until the ADMIN closes.
--   3. Control rule (feria_calc, the only place it is computed; preview and closing call it):
--        público = cargado − devuelto − merma − clientes (per product, never negative); promo units ≤ público;
--        esperado = Σ público sin promo × precio de feria + Σ promo units at the promo price split by list value (cents per line);
--        MP de la feria = MP inflows of the day (payment / inflow, refunds subtract; no own transfers, no aportes, minus what is
--          allocated to a client) − Mercado Pago collections declared that day (the feria's own public declaration excluded; the MP
--          sales to clients of every V2 feria of that day included);
--        efectivo del público = contado − fondo + gastos − efectivo cobrado a clientes; diferencia = efectivo del público + MP − esperado.
--   4. feria_cerrar (ADMIN): public sale = one delivered CONSUMIDOR FINAL pedido of the feria (one line per product, promo lines);
--      each client sale = one delivered pedido of the client in the feria (cash → collection in the cash account; MP → declared
--      collection that day; unpaid → stays on the current account); public MP → declared collection of CONSUMIDOR FINAL (no money);
--      public cash → collection of max(esperado − MP, 0); the rest of the real cash → one ADJUSTMENT on the cash account; each expense →
--      a casual purchase paid in cash from the cash account in its category. P&L: «Diferencia de caja» = feria_cierre.diferencia.
--      feria_reabrir (ADMIN, reason, open period) compensates every effect and reopens the session (the closing stays as ANULADO).
--   5. idx_pedidos_one_aggregate_per_session ignores CANCELLED orders (a reopened feria closes again with a new aggregate).
--   6. fin_operation_list (0152 body) gains p_pay_from / p_pay_to: rows paid / collected / done whose movement date is in the range.
--   New enum values are compared as text in this file (Postgres refuses to use them in the transaction that adds them).
-- ============================================================================

ALTER TYPE rol_type ADD VALUE IF NOT EXISTS 'FERIA';

ALTER TABLE sales_session ADD COLUMN feria_v2 BOOLEAN NOT NULL DEFAULT false;

DROP INDEX idx_pedidos_one_aggregate_per_session;
CREATE UNIQUE INDEX idx_pedidos_one_aggregate_per_session ON pedidos(sales_session_id) WHERE is_aggregated_retail AND estado <> 'CANCELLED';

-- ── tables ──────────────────────────────────────────────────────────────────
CREATE TABLE feria_item (
  sales_session_id UUID          NOT NULL REFERENCES sales_session(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  producto_id      UUID          NOT NULL REFERENCES products(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  cargado          NUMERIC(15,4) NOT NULL CHECK (cargado >= 0),
  precio           NUMERIC(15,2) NOT NULL CHECK (precio >= 0),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_by       UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  PRIMARY KEY (sales_session_id, producto_id)
);

CREATE TABLE feria_promo (
  id               UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_session_id UUID          NOT NULL REFERENCES sales_session(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  descripcion      TEXT          NOT NULL CHECK (btrim(descripcion) <> '' AND length(descripcion) <= 120),
  precio           NUMERIC(15,2) NOT NULL CHECK (precio > 0),
  en_feria         BOOLEAN       NOT NULL,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  created_by       UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  anulada_at       TIMESTAMPTZ,
  anulada_by       UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT chk_feria_promo_anulada CHECK ((anulada_at IS NULL) = (anulada_by IS NULL))
);
CREATE INDEX idx_feria_promo_session ON feria_promo(sales_session_id);

CREATE TABLE feria_promo_item (
  promo_id    UUID          NOT NULL REFERENCES feria_promo(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  producto_id UUID          NOT NULL REFERENCES products(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  cantidad    NUMERIC(15,4) NOT NULL CHECK (cantidad > 0),
  PRIMARY KEY (promo_id, producto_id)
);

CREATE TABLE feria_promo_uso (
  id         BIGSERIAL    PRIMARY KEY,
  promo_id   UUID         NOT NULL REFERENCES feria_promo(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  veces      INTEGER      NOT NULL CHECK (veces > 0),
  client_key VARCHAR(100) UNIQUE CHECK (client_key IS NULL OR btrim(client_key) <> ''),
  created_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
  created_by UUID         REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  anulada_at TIMESTAMPTZ,
  anulada_by UUID         REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT chk_feria_promo_uso_anulada CHECK ((anulada_at IS NULL) = (anulada_by IS NULL))
);
CREATE INDEX idx_feria_promo_uso_promo ON feria_promo_uso(promo_id);

CREATE TABLE feria_merma (
  id               BIGSERIAL     PRIMARY KEY,
  sales_session_id UUID          NOT NULL REFERENCES sales_session(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  producto_id      UUID          NOT NULL REFERENCES products(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  cantidad         NUMERIC(15,4) NOT NULL CHECK (cantidad > 0),
  motivo           TEXT          NOT NULL CHECK (btrim(motivo) <> '' AND length(motivo) <= 200),
  client_key       VARCHAR(100)  UNIQUE CHECK (client_key IS NULL OR btrim(client_key) <> ''),
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  created_by       UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  anulada_at       TIMESTAMPTZ,
  anulada_by       UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT chk_feria_merma_anulada CHECK ((anulada_at IS NULL) = (anulada_by IS NULL))
);
CREATE INDEX idx_feria_merma_session ON feria_merma(sales_session_id);

CREATE TABLE feria_gasto (
  id                  BIGSERIAL     PRIMARY KEY,
  sales_session_id    UUID          NOT NULL REFERENCES sales_session(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  expense_category_id UUID          NOT NULL REFERENCES expense_category(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  concepto            TEXT          NOT NULL CHECK (btrim(concepto) <> '' AND length(concepto) <= 200),
  importe             NUMERIC(15,2) NOT NULL CHECK (importe > 0),
  client_key          VARCHAR(100)  UNIQUE CHECK (client_key IS NULL OR btrim(client_key) <> ''),
  created_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),
  created_by          UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  anulada_at          TIMESTAMPTZ,
  anulada_by          UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT chk_feria_gasto_anulada CHECK ((anulada_at IS NULL) = (anulada_by IS NULL))
);
CREATE INDEX idx_feria_gasto_session ON feria_gasto(sales_session_id);

CREATE TABLE feria_venta (
  id               UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_session_id UUID         NOT NULL REFERENCES sales_session(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  cliente_id       UUID         NOT NULL REFERENCES clients(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  pago             VARCHAR(20)  NOT NULL CHECK (pago IN ('EFECTIVO', 'MP', 'CUENTA_CORRIENTE')),
  client_key       VARCHAR(100) UNIQUE CHECK (client_key IS NULL OR btrim(client_key) <> ''),
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  created_by       UUID         REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  anulada_at       TIMESTAMPTZ,
  anulada_by       UUID         REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT chk_feria_venta_anulada CHECK ((anulada_at IS NULL) = (anulada_by IS NULL))
);
CREATE INDEX idx_feria_venta_session ON feria_venta(sales_session_id);

CREATE TABLE feria_venta_linea (
  id              BIGSERIAL     PRIMARY KEY,
  venta_id        UUID          NOT NULL REFERENCES feria_venta(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  producto_id     UUID          NOT NULL REFERENCES products(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  cantidad        NUMERIC(15,4) NOT NULL CHECK (cantidad > 0),
  precio          NUMERIC(15,2) NOT NULL CHECK (precio >= 0),
  precio_sugerido NUMERIC(15,2),
  UNIQUE (venta_id, producto_id)
);

CREATE TABLE feria_novedad (
  id               BIGSERIAL   PRIMARY KEY,
  sales_session_id UUID        NOT NULL REFERENCES sales_session(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  texto            TEXT        NOT NULL CHECK (btrim(texto) <> '' AND length(texto) <= 500),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by       UUID        REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX idx_feria_novedad_session ON feria_novedad(sales_session_id);

CREATE TABLE feria_cierre (
  id                UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_session_id  UUID          NOT NULL REFERENCES sales_session(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  estado            VARCHAR(10)   NOT NULL DEFAULT 'VIGENTE' CHECK (estado IN ('VIGENTE', 'ANULADO')),
  fecha             DATE          NOT NULL,
  cash_account_id   UUID          NOT NULL REFERENCES financial_account(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  opening_float     NUMERIC(15,2) NOT NULL,
  counted_cash      NUMERIC(15,2) NOT NULL,
  efectivo_clientes NUMERIC(15,2) NOT NULL,
  gastos            NUMERIC(15,2) NOT NULL,
  mp_ingresos       NUMERIC(15,2) NOT NULL,
  mp_descontado     NUMERIC(15,2) NOT NULL,
  mp_feria          NUMERIC(15,2) NOT NULL,
  esperado          NUMERIC(15,2) NOT NULL,
  efectivo_publico  NUMERIC(15,2) NOT NULL,
  diferencia        NUMERIC(15,2) NOT NULL,
  resumen           JSONB         NOT NULL,
  public_pedido_id  UUID          REFERENCES pedidos(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  idempotency_key   VARCHAR(100)  NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
  created_by        UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  anulado_at        TIMESTAMPTZ,
  anulado_by        UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  motivo_anulacion  TEXT,
  CONSTRAINT chk_feria_cierre_anulado CHECK ((estado = 'ANULADO') = (anulado_at IS NOT NULL)
                                         AND (anulado_at IS NULL) = (anulado_by IS NULL)
                                         AND (anulado_at IS NULL) = (motivo_anulacion IS NULL))
);
CREATE UNIQUE INDEX uq_feria_cierre_vigente ON feria_cierre(sales_session_id) WHERE estado = 'VIGENTE';
CREATE INDEX idx_feria_cierre_fecha ON feria_cierre(fecha);

CREATE TABLE feria_cierre_efecto (
  id        BIGSERIAL     PRIMARY KEY,
  cierre_id UUID          NOT NULL REFERENCES feria_cierre(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  tipo      VARCHAR(12)   NOT NULL CHECK (tipo IN ('PEDIDO', 'COBRO', 'DECLARADO', 'GASTO', 'AJUSTE')),
  ref_uuid  UUID,
  ref_op    BIGINT        REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  monto     NUMERIC(15,2),
  CONSTRAINT chk_feria_cierre_efecto_ref CHECK (CASE tipo WHEN 'AJUSTE' THEN ref_op IS NOT NULL AND monto IS NOT NULL
                                                         WHEN 'GASTO' THEN ref_uuid IS NOT NULL AND ref_op IS NOT NULL
                                                         ELSE ref_uuid IS NOT NULL END)
);
CREATE INDEX idx_feria_cierre_efecto_cierre ON feria_cierre_efecto(cierre_id);

DO $g$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['feria_item', 'feria_promo', 'feria_promo_item', 'feria_promo_uso', 'feria_merma', 'feria_gasto', 'feria_venta',
                           'feria_venta_linea', 'feria_novedad', 'feria_cierre', 'feria_cierre_efecto'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I OWNER TO postgres', t);
    EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC, anon, authenticated, service_role', t);
    EXECUTE format('GRANT SELECT ON TABLE %I TO authenticated', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO authenticated USING (current_app_role() = %L)', t || '_admin_select', t, 'ADMIN');
  END LOOP;
  FOREACH t IN ARRAY ARRAY['feria_promo_uso_id_seq', 'feria_merma_id_seq', 'feria_gasto_id_seq', 'feria_venta_linea_id_seq', 'feria_novedad_id_seq',
                           'feria_cierre_efecto_id_seq'] LOOP
    EXECUTE format('REVOKE ALL ON SEQUENCE %I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
END $g$;

-- ── internal helpers (no API role can execute them) ─────────────────────────
-- the caller's role, ADMIN or FERIA (anything else is refused)
CREATE FUNCTION feria_actor()
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_role TEXT := current_app_role();
BEGIN
  IF v_role IS NULL OR v_role NOT IN ('ADMIN', 'FERIA') THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN or FERIA required';
  END IF;
  RETURN v_role;
END $$;

-- a V2 feria still open, locked; its period must be open
CREATE FUNCTION feria_abierta(p_session UUID)
RETURNS sales_session LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_s sales_session;
BEGIN
  SELECT * INTO v_s FROM sales_session WHERE id = p_session FOR UPDATE;
  IF NOT FOUND OR NOT v_s.feria_v2 THEN
    RAISE EXCEPTION 'FERIA_NOT_FOUND';
  END IF;
  IF v_s.estado <> 'OPEN' THEN
    RAISE EXCEPTION 'FERIA_CERRADA: the feria is already closed';
  END IF;
  PERFORM assert_period_open(v_s.session_date);
  RETURN v_s;
END $$;

-- «Feria 5/12»
CREATE FUNCTION feria_etiqueta(p_date DATE)
RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT 'Feria ' || to_char(p_date, 'FMDD/FMMM');
$$;

-- the product must be in the feria's load
CREATE FUNCTION feria_assert_producto(p_session UUID, p_producto UUID)
RETURNS VOID LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM feria_item WHERE sales_session_id = p_session AND producto_id = p_producto) THEN
    RAISE EXCEPTION 'FERIA_PRODUCTO_NO_CARGADO: the product is not in this feria''s load';
  END IF;
END $$;

-- quantity: > 0 (or ≥ 0), at most 4 decimals
CREATE FUNCTION feria_assert_cantidad(p_q NUMERIC, p_zero_ok BOOLEAN)
RETURNS VOID LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF p_q IS NULL OR p_q < 0 OR (p_q = 0 AND NOT p_zero_ok) OR p_q <> round(p_q, 4) OR p_q > 1000000 THEN
    RAISE EXCEPTION 'INVALID_QUANTITY';
  END IF;
END $$;

-- money: ≥ 0 (or > 0), 2 decimals
CREATE FUNCTION feria_assert_monto(p_a NUMERIC, p_zero_ok BOOLEAN)
RETURNS VOID LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF p_a IS NULL OR p_a < 0 OR (p_a = 0 AND NOT p_zero_ok) OR p_a <> round(p_a, 2) OR p_a > 1000000000 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END IF;
END $$;

-- load / update products and feria prices: [{producto_id, cargado, precio}] (a product not listed keeps its row)
CREATE FUNCTION feria_guardar_items(p_session UUID, p_items JSONB)
RETURNS VOID LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  x JSONB;
  v_prod UUID;
  v_q NUMERIC;
  v_p NUMERIC;
BEGIN
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'INVALID_ITEMS';
  END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    BEGIN
      v_prod := (x->>'producto_id')::UUID;
      v_q := (x->>'cargado')::NUMERIC;
      v_p := (x->>'precio')::NUMERIC;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'INVALID_ITEMS';
    END;
    IF NOT EXISTS (SELECT 1 FROM products WHERE id = v_prod AND activo AND NOT is_system AND product_type::TEXT <> 'INPUT') THEN
      RAISE EXCEPTION 'PRODUCT_NOT_FOUND';
    END IF;
    PERFORM feria_assert_cantidad(v_q, true);
    PERFORM feria_assert_monto(v_p, true);
    INSERT INTO feria_item (sales_session_id, producto_id, cargado, precio, updated_by)
    VALUES (p_session, v_prod, v_q, v_p, auth.uid())
    ON CONFLICT (sales_session_id, producto_id) DO UPDATE SET cargado = EXCLUDED.cargado, precio = EXCLUDED.precio, updated_at = now(), updated_by = auth.uid();
  END LOOP;
END $$;

-- a promo: {descripcion, precio, items: [{producto_id, cantidad}]}
CREATE FUNCTION feria_promo_nueva(p_session UUID, p_promo JSONB, p_en_feria BOOLEAN)
RETURNS UUID LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_id UUID := gen_random_uuid();
  v_desc TEXT;
  v_precio NUMERIC;
  x JSONB;
  v_prod UUID;
  v_q NUMERIC;
BEGIN
  IF jsonb_typeof(p_promo) IS DISTINCT FROM 'object' OR jsonb_typeof(p_promo->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p_promo->'items') = 0 THEN
    RAISE EXCEPTION 'INVALID_PROMO: a promo needs a description, a price and at least one product';
  END IF;
  v_desc := nullif(btrim(p_promo->>'descripcion'), '');
  IF v_desc IS NULL OR length(v_desc) > 120 THEN
    RAISE EXCEPTION 'INVALID_PROMO: description required (up to 120 characters)';
  END IF;
  BEGIN
    v_precio := (p_promo->>'precio')::NUMERIC;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END;
  PERFORM feria_assert_monto(v_precio, false);
  INSERT INTO feria_promo (id, sales_session_id, descripcion, precio, en_feria, created_by)
  VALUES (v_id, p_session, v_desc, v_precio, p_en_feria, auth.uid());
  FOR x IN SELECT * FROM jsonb_array_elements(p_promo->'items') LOOP
    BEGIN
      v_prod := (x->>'producto_id')::UUID;
      v_q := (x->>'cantidad')::NUMERIC;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'INVALID_PROMO';
    END;
    PERFORM feria_assert_producto(p_session, v_prod);
    PERFORM feria_assert_cantidad(v_q, false);
    INSERT INTO feria_promo_item (promo_id, producto_id, cantidad) VALUES (v_id, v_prod, v_q)
    ON CONFLICT (promo_id, producto_id) DO UPDATE SET cantidad = feria_promo_item.cantidad + EXCLUDED.cantidad;
  END LOOP;
  RETURN v_id;
END $$;

-- the price a client is offered for a product: the last price it paid (delivered orders), else Mayorista, else the feria price
CREATE FUNCTION feria_precio_cliente(p_session UUID, p_cliente UUID, p_producto UUID)
RETURNS NUMERIC LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(
    (SELECT l.precio_unitario FROM pedidos p JOIN pedido_lineas l ON l.pedido_id = p.id AND l.is_current
      WHERE p.cliente_id = p_cliente AND p.estado = 'DELIVERED' AND l.producto_id = p_producto AND NOT p.is_aggregated_retail
      ORDER BY p.delivered_date DESC, p.delivered_at DESC LIMIT 1),
    (SELECT h.precio FROM price_history h WHERE h.producto_id = p_producto AND h.price_list_type = 'MAYORISTA' AND h.effective_to IS NULL),
    (SELECT i.precio FROM feria_item i WHERE i.sales_session_id = p_session AND i.producto_id = p_producto));
$$;

-- client-key replay of a load row: the row id when that key exists
CREATE FUNCTION feria_assert_key(p_key TEXT)
RETURNS VOID LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF p_key IS NOT NULL AND (btrim(p_key) = '' OR length(p_key) > 100) THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 100 characters';
  END IF;
END $$;

-- ── the control rule (preview and closing) ──────────────────────────────────
-- p_devueltos: {producto_id: cantidad} (missing = 0). Returns every number of the closing; raises when the stock does not add up.
CREATE FUNCTION feria_calc(p_session UUID, p_devueltos JSONB, p_counted NUMERIC, p_float NUMERIC)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_s        sales_session;
  v_float    NUMERIC := coalesce(p_float, 0);
  v_k        TEXT;
  v_v        NUMERIC;
  r          RECORD;
  c          RECORD;
  v_pub      NUMERIC;
  v_normal   NUMERIC;
  v_lineas   JSONB := '[]'::jsonb;
  v_prods    JSONB := '[]'::jsonb;
  v_val      NUMERIC;
  v_units    NUMERIC;
  v_unit     NUMERIC;
  v_esperado NUMERIC := 0;
  v_lista    NUMERIC := 0;
  v_mp_in    NUMERIC;
  v_mp_decl  NUMERIC;
  v_mp       NUMERIC;
  v_cli_cash NUMERIC;
  v_gastos   NUMERIC;
  v_pub_cash NUMERIC;
  v_alerta   BOOLEAN := false;
  v_pct      NUMERIC;
BEGIN
  SELECT * INTO v_s FROM sales_session WHERE id = p_session;
  IF NOT FOUND OR NOT v_s.feria_v2 THEN
    RAISE EXCEPTION 'FERIA_NOT_FOUND';
  END IF;
  PERFORM feria_assert_monto(p_counted, true);
  PERFORM feria_assert_monto(v_float, true);
  IF p_devueltos IS NOT NULL AND jsonb_typeof(p_devueltos) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_RETURNS';
  END IF;
  FOR v_k IN SELECT jsonb_object_keys(coalesce(p_devueltos, '{}'::jsonb)) LOOP
    BEGIN
      v_v := (p_devueltos->>v_k)::NUMERIC;
      PERFORM feria_assert_producto(p_session, v_k::UUID);
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'INVALID_RETURNS';
    END;
    PERFORM feria_assert_cantidad(v_v, true);
  END LOOP;

  FOR r IN
    WITH me AS (SELECT producto_id, sum(cantidad) AS q FROM feria_merma WHERE sales_session_id = p_session AND anulada_at IS NULL GROUP BY 1),
         cl AS (SELECT l.producto_id, sum(l.cantidad) AS q, sum(round(l.cantidad * l.precio, 2)) AS imp
                  FROM feria_venta v JOIN feria_venta_linea l ON l.venta_id = v.id
                 WHERE v.sales_session_id = p_session AND v.anulada_at IS NULL GROUP BY 1),
         pr AS (SELECT pi.producto_id, sum(u.veces * pi.cantidad) AS q
                  FROM feria_promo pm JOIN feria_promo_uso u ON u.promo_id = pm.id AND u.anulada_at IS NULL
                  JOIN feria_promo_item pi ON pi.promo_id = pm.id
                 WHERE pm.sales_session_id = p_session AND pm.anulada_at IS NULL GROUP BY 1)
    SELECT i.producto_id, p.nombre::TEXT AS nombre, i.cargado, i.precio,
           coalesce((p_devueltos->>i.producto_id::TEXT)::NUMERIC, 0) AS devuelto,
           coalesce(me.q, 0) AS merma, coalesce(cl.q, 0) AS clientes, coalesce(cl.imp, 0) AS importe_clientes, coalesce(pr.q, 0) AS promo
      FROM feria_item i JOIN products p ON p.id = i.producto_id
      LEFT JOIN me ON me.producto_id = i.producto_id LEFT JOIN cl ON cl.producto_id = i.producto_id LEFT JOIN pr ON pr.producto_id = i.producto_id
     WHERE i.sales_session_id = p_session
     ORDER BY p.nombre
  LOOP
    v_pub := r.cargado - r.devuelto - r.merma - r.clientes;
    IF v_pub < 0 THEN
      RAISE EXCEPTION 'FERIA_STOCK_NEGATIVO: % — cargado %, devuelto %, merma %, clientes %', r.nombre, r.cargado, r.devuelto, r.merma, r.clientes;
    END IF;
    IF r.promo > v_pub THEN
      RAISE EXCEPTION 'FERIA_PROMO_EXCEDE: % — % en promos y % vendidos al público', r.nombre, r.promo, v_pub;
    END IF;
    v_normal := v_pub - r.promo;
    IF v_normal > 0 THEN
      v_lineas := v_lineas || jsonb_build_object('producto_id', r.producto_id, 'nombre', r.nombre, 'cantidad', v_normal, 'precio', r.precio,
                                                 'subtotal', round(v_normal * r.precio, 2), 'promo', NULL);
    END IF;
    v_lista := v_lista + round(v_pub * r.precio, 2);
    v_pct := CASE WHEN r.cargado > 0 THEN round(r.merma * 100 / r.cargado, 1) ELSE 0 END;
    v_alerta := v_alerta OR v_pct > 3;
    v_prods := v_prods || jsonb_build_object('producto_id', r.producto_id, 'nombre', r.nombre, 'cargado', r.cargado, 'devuelto', r.devuelto,
                                             'merma', r.merma, 'merma_pct', v_pct, 'merma_alerta', v_pct > 3, 'clientes', r.clientes,
                                             'importe_clientes', r.importe_clientes, 'publico', v_pub, 'en_promo', r.promo, 'precio', r.precio);
  END LOOP;

  -- promo lines: the promo price split over its products by list value (by units when the list value is 0)
  FOR r IN SELECT pm.id, pm.descripcion, pm.precio, sum(u.veces) AS veces
             FROM feria_promo pm JOIN feria_promo_uso u ON u.promo_id = pm.id AND u.anulada_at IS NULL
            WHERE pm.sales_session_id = p_session AND pm.anulada_at IS NULL
            GROUP BY pm.id, pm.descripcion, pm.precio, pm.created_at ORDER BY pm.created_at, pm.id
  LOOP
    SELECT sum(pi.cantidad * i.precio), sum(pi.cantidad) INTO v_val, v_units
      FROM feria_promo_item pi JOIN feria_item i ON i.sales_session_id = p_session AND i.producto_id = pi.producto_id
     WHERE pi.promo_id = r.id;
    FOR c IN SELECT pi.producto_id, p.nombre::TEXT AS nombre, pi.cantidad, i.precio
               FROM feria_promo_item pi JOIN feria_item i ON i.sales_session_id = p_session AND i.producto_id = pi.producto_id
               JOIN products p ON p.id = pi.producto_id
              WHERE pi.promo_id = r.id ORDER BY p.nombre
    LOOP
      v_unit := round(CASE WHEN v_val > 0 THEN r.precio * c.precio / v_val ELSE r.precio / v_units END, 2);
      v_lineas := v_lineas || jsonb_build_object('producto_id', c.producto_id, 'nombre', c.nombre || ' (promo ' || r.descripcion || ')',
                                                 'cantidad', r.veces * c.cantidad, 'precio', v_unit, 'subtotal', round(r.veces * c.cantidad * v_unit, 2),
                                                 'promo', r.descripcion);
    END LOOP;
  END LOOP;
  SELECT coalesce(sum((l->>'subtotal')::NUMERIC), 0) INTO v_esperado FROM jsonb_array_elements(v_lineas) l;

  -- Mercado Pago of the day
  SELECT coalesce(sum(m.gross_amount), 0) - coalesce(sum((SELECT sum(a.amount) FROM mp_client_allocation a WHERE a.mp_financial_movement_id = m.id)), 0)
    INTO v_mp_in
    FROM mp_financial_movement m
   WHERE m.movement_kind IN ('payment', 'inflow') AND m.gross_amount <> 0 AND m.occurred_date = v_s.session_date
     AND NOT EXISTS (SELECT 1 FROM mp_inbound_reclassification x WHERE x.mp_financial_movement_id = m.id)
     AND NOT EXISTS (SELECT 1 FROM mp_inbound_contribution x WHERE x.mp_financial_movement_id = m.id);
  SELECT coalesce(sum(d.amount), 0) INTO v_mp_decl
    FROM declared_collection d
   WHERE d.effective_date = v_s.session_date AND d.idempotency_key NOT LIKE 'FERIA:%'
     AND NOT EXISTS (SELECT 1 FROM declared_collection_reversal x WHERE x.declared_collection_id = d.id);
  v_mp_decl := v_mp_decl + (SELECT coalesce(sum(round(l.cantidad * l.precio, 2)), 0)
                              FROM feria_venta v JOIN sales_session s ON s.id = v.sales_session_id AND s.feria_v2 AND s.session_date = v_s.session_date
                              JOIN feria_venta_linea l ON l.venta_id = v.id
                             WHERE v.pago = 'MP' AND v.anulada_at IS NULL);
  v_mp := greatest(v_mp_in - v_mp_decl, 0);

  SELECT coalesce(sum(round(l.cantidad * l.precio, 2)), 0) INTO v_cli_cash
    FROM feria_venta v JOIN feria_venta_linea l ON l.venta_id = v.id
   WHERE v.sales_session_id = p_session AND v.anulada_at IS NULL AND v.pago = 'EFECTIVO';
  SELECT coalesce(sum(importe), 0) INTO v_gastos FROM feria_gasto WHERE sales_session_id = p_session AND anulada_at IS NULL;
  v_pub_cash := p_counted - v_float + v_gastos - v_cli_cash;

  RETURN jsonb_build_object(
    'sales_session_id', p_session, 'fecha', v_s.session_date, 'etiqueta', feria_etiqueta(v_s.session_date),
    'productos', v_prods, 'lineas', v_lineas,
    'esperado', v_esperado, 'a_precio_de_lista', v_lista, 'descuento_promos', v_lista - v_esperado,
    'mp_ingresos', v_mp_in, 'mp_descontado', v_mp_decl, 'mp_feria', v_mp,
    'efectivo_contado', p_counted, 'fondo_inicial', v_float, 'gastos', v_gastos, 'efectivo_clientes', v_cli_cash,
    'importe_clientes', (SELECT coalesce(sum(round(l.cantidad * l.precio, 2)), 0) FROM feria_venta v JOIN feria_venta_linea l ON l.venta_id = v.id
                           WHERE v.sales_session_id = p_session AND v.anulada_at IS NULL),
    'efectivo_publico', v_pub_cash, 'real', v_pub_cash + v_mp, 'diferencia', v_pub_cash + v_mp - v_esperado,
    'merma_alerta', v_alerta);
END $$;

DO $g$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['feria_actor()', 'feria_abierta(uuid)', 'feria_etiqueta(date)', 'feria_assert_producto(uuid,uuid)',
                           'feria_assert_cantidad(numeric,boolean)', 'feria_assert_monto(numeric,boolean)', 'feria_guardar_items(uuid,jsonb)',
                           'feria_promo_nueva(uuid,jsonb,boolean)', 'feria_precio_cliente(uuid,uuid,uuid)', 'feria_assert_key(text)',
                           'feria_calc(uuid,jsonb,numeric,numeric)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
END $g$;

-- ── ADMIN: open a feria (the day before) ────────────────────────────────────
-- p_items [{producto_id, cargado, precio}], p_promos [{descripcion, precio, items: [{producto_id, cantidad}]}]
CREATE FUNCTION feria_abrir(p_date DATE, p_location TEXT, p_items JSONB, p_promos JSONB, p_idempotency_key TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_id  UUID;
  v_loc TEXT := coalesce(nullif(btrim(p_location), ''), 'Feria');
  x     JSONB;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 100 characters';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('feria_abrir:' || p_idempotency_key, 0));
  SELECT id INTO v_id FROM sales_session WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object('replayed', true, 'sales_session_id', v_id);
  END IF;
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'BUSINESS_DATE_REQUIRED';
  END IF;
  IF length(v_loc) > 100 THEN
    RAISE EXCEPTION 'INVALID_LOCATION: up to 100 characters';
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'FERIA_SIN_CARGA: load at least one product';
  END IF;
  IF p_promos IS NOT NULL AND jsonb_typeof(p_promos) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PROMO';
  END IF;
  PERFORM assert_period_open(p_date);
  INSERT INTO sales_session (session_date, location, estado, opened_by, idempotency_key, feria_v2)
  VALUES (p_date, v_loc, 'OPEN', v_uid, p_idempotency_key, true)
  RETURNING id INTO v_id;
  PERFORM feria_guardar_items(v_id, p_items);
  IF NOT EXISTS (SELECT 1 FROM feria_item WHERE sales_session_id = v_id AND cargado > 0) THEN
    RAISE EXCEPTION 'FERIA_SIN_CARGA: load at least one product';
  END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(coalesce(p_promos, '[]'::jsonb)) LOOP
    PERFORM feria_promo_nueva(v_id, x, false);
  END LOOP;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, performed_by)
  VALUES ('sales_session', v_id::TEXT, 'FERIA_ABRIR',
          jsonb_build_object('session_date', p_date, 'location', v_loc, 'items', p_items, 'promos', coalesce(p_promos, '[]'::jsonb)), v_uid);
  RETURN jsonb_build_object('replayed', false, 'sales_session_id', v_id, 'etiqueta', feria_etiqueta(p_date));
END $$;

-- ── ADMIN: change the load / feria prices / add predefined promos while open ─
CREATE FUNCTION feria_guardar_carga(p_session UUID, p_items JSONB, p_promos JSONB DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_s sales_session;
  x   JSONB;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  v_s := feria_abierta(p_session);
  PERFORM feria_guardar_items(p_session, coalesce(p_items, '[]'::jsonb));
  IF p_promos IS NOT NULL AND jsonb_typeof(p_promos) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PROMO';
  END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(coalesce(p_promos, '[]'::jsonb)) LOOP
    PERFORM feria_promo_nueva(p_session, x, false);
  END LOOP;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, performed_by)
  VALUES ('sales_session', p_session::TEXT, 'FERIA_CARGA', jsonb_build_object('items', p_items, 'promos', p_promos), auth.uid());
  RETURN jsonb_build_object('sales_session_id', p_session);
END $$;

-- ── ADMIN or FERIA: merma ───────────────────────────────────────────────────
CREATE FUNCTION feria_cargar_merma(p_session UUID, p_producto UUID, p_cantidad NUMERIC, p_motivo TEXT, p_client_key TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_s  sales_session;
  v_id BIGINT;
  v_m  TEXT := nullif(btrim(p_motivo), '');
BEGIN
  PERFORM feria_actor();
  PERFORM feria_assert_key(p_client_key);
  SELECT id INTO v_id FROM feria_merma WHERE client_key = p_client_key;
  IF FOUND THEN RETURN jsonb_build_object('replayed', true, 'id', v_id); END IF;
  v_s := feria_abierta(p_session);
  PERFORM feria_assert_producto(p_session, p_producto);
  PERFORM feria_assert_cantidad(p_cantidad, false);
  IF v_m IS NULL OR length(v_m) > 200 THEN
    RAISE EXCEPTION 'REASON_REQUIRED: say what happened (up to 200 characters)';
  END IF;
  INSERT INTO feria_merma (sales_session_id, producto_id, cantidad, motivo, client_key, created_by)
  VALUES (p_session, p_producto, p_cantidad, v_m, p_client_key, auth.uid()) RETURNING id INTO v_id;
  RETURN jsonb_build_object('replayed', false, 'id', v_id);
END $$;

-- ── ADMIN or FERIA: a promo used p_veces times (p_promo_id: a predefined one; NULL: p_promo is armed now, en la feria) ─
CREATE FUNCTION feria_cargar_promo(p_session UUID, p_promo_id UUID, p_promo JSONB, p_veces INTEGER, p_client_key TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_s     sales_session;
  v_id    BIGINT;
  v_promo UUID := p_promo_id;
BEGIN
  PERFORM feria_actor();
  PERFORM feria_assert_key(p_client_key);
  SELECT id INTO v_id FROM feria_promo_uso WHERE client_key = p_client_key;
  IF FOUND THEN RETURN jsonb_build_object('replayed', true, 'id', v_id); END IF;
  v_s := feria_abierta(p_session);
  IF p_veces IS NULL OR p_veces <= 0 OR p_veces > 10000 THEN
    RAISE EXCEPTION 'INVALID_QUANTITY';
  END IF;
  IF v_promo IS NULL THEN
    v_promo := feria_promo_nueva(p_session, p_promo, true);
  ELSIF NOT EXISTS (SELECT 1 FROM feria_promo WHERE id = v_promo AND sales_session_id = p_session AND anulada_at IS NULL) THEN
    RAISE EXCEPTION 'PROMO_NOT_FOUND';
  END IF;
  INSERT INTO feria_promo_uso (promo_id, veces, client_key, created_by) VALUES (v_promo, p_veces, p_client_key, auth.uid()) RETURNING id INTO v_id;
  RETURN jsonb_build_object('replayed', false, 'id', v_id, 'promo_id', v_promo);
END $$;

-- ── ADMIN or FERIA: an expense paid with the feria's cash ───────────────────
CREATE FUNCTION feria_cargar_gasto(p_session UUID, p_category UUID, p_concepto TEXT, p_importe NUMERIC, p_client_key TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_s  sales_session;
  v_id BIGINT;
  v_c  TEXT := nullif(btrim(p_concepto), '');
BEGIN
  PERFORM feria_actor();
  PERFORM feria_assert_key(p_client_key);
  SELECT id INTO v_id FROM feria_gasto WHERE client_key = p_client_key;
  IF FOUND THEN RETURN jsonb_build_object('replayed', true, 'id', v_id); END IF;
  v_s := feria_abierta(p_session);
  IF NOT EXISTS (SELECT 1 FROM expense_category WHERE id = p_category AND activo) THEN
    RAISE EXCEPTION 'CATEGORY_NOT_FOUND';
  END IF;
  IF v_c IS NULL OR length(v_c) > 200 THEN
    RAISE EXCEPTION 'CONCEPT_REQUIRED: up to 200 characters';
  END IF;
  PERFORM feria_assert_monto(p_importe, false);
  INSERT INTO feria_gasto (sales_session_id, expense_category_id, concepto, importe, client_key, created_by)
  VALUES (p_session, p_category, v_c, p_importe, p_client_key, auth.uid()) RETURNING id INTO v_id;
  RETURN jsonb_build_object('replayed', false, 'id', v_id);
END $$;

-- ── ADMIN or FERIA: a sale to a registered client (unpaid or at another price) ─
-- p_lineas [{producto_id, cantidad, precio}]; p_pago EFECTIVO | MP | CUENTA_CORRIENTE
CREATE FUNCTION feria_cargar_venta(p_session UUID, p_cliente UUID, p_pago TEXT, p_lineas JSONB, p_client_key TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_s     sales_session;
  v_id    UUID;
  x       JSONB;
  v_prod  UUID;
  v_q     NUMERIC;
  v_p     NUMERIC;
  v_total NUMERIC := 0;
BEGIN
  PERFORM feria_actor();
  PERFORM feria_assert_key(p_client_key);
  SELECT id INTO v_id FROM feria_venta WHERE client_key = p_client_key;
  IF FOUND THEN RETURN jsonb_build_object('replayed', true, 'id', v_id); END IF;
  v_s := feria_abierta(p_session);
  IF NOT EXISTS (SELECT 1 FROM clients WHERE id = p_cliente AND activo AND nombre <> 'CONSUMIDOR FINAL') THEN
    RAISE EXCEPTION 'CLIENT_NOT_FOUND_OR_INACTIVE';
  END IF;
  IF p_pago IS NULL OR p_pago NOT IN ('EFECTIVO', 'MP', 'CUENTA_CORRIENTE') THEN
    RAISE EXCEPTION 'INVALID_PAYMENT';
  END IF;
  IF jsonb_typeof(p_lineas) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lineas) = 0 THEN
    RAISE EXCEPTION 'INVALID_LINES';
  END IF;
  v_id := gen_random_uuid();
  INSERT INTO feria_venta (id, sales_session_id, cliente_id, pago, client_key, created_by)
  VALUES (v_id, p_session, p_cliente, p_pago, p_client_key, auth.uid());
  FOR x IN SELECT * FROM jsonb_array_elements(p_lineas) LOOP
    BEGIN
      v_prod := (x->>'producto_id')::UUID;
      v_q := (x->>'cantidad')::NUMERIC;
      v_p := (x->>'precio')::NUMERIC;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'INVALID_LINES';
    END;
    PERFORM feria_assert_producto(p_session, v_prod);
    PERFORM feria_assert_cantidad(v_q, false);
    PERFORM feria_assert_monto(v_p, true);
    IF EXISTS (SELECT 1 FROM feria_venta_linea WHERE venta_id = v_id AND producto_id = v_prod) THEN
      RAISE EXCEPTION 'INVALID_LINES: one line per product';
    END IF;
    INSERT INTO feria_venta_linea (venta_id, producto_id, cantidad, precio, precio_sugerido)
    VALUES (v_id, v_prod, v_q, v_p, feria_precio_cliente(p_session, p_cliente, v_prod));
    v_total := v_total + round(v_q * v_p, 2);
  END LOOP;
  IF v_total <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: the sale has no amount';
  END IF;
  RETURN jsonb_build_object('replayed', false, 'id', v_id, 'total', v_total);
END $$;

-- ── ADMIN or FERIA: a free-text note ────────────────────────────────────────
CREATE FUNCTION feria_cargar_novedad(p_session UUID, p_texto TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_s  sales_session;
  v_id BIGINT;
  v_t  TEXT := nullif(btrim(p_texto), '');
BEGIN
  PERFORM feria_actor();
  v_s := feria_abierta(p_session);
  IF v_t IS NULL OR length(v_t) > 500 THEN
    RAISE EXCEPTION 'INVALID_TEXT: 1 to 500 characters';
  END IF;
  INSERT INTO feria_novedad (sales_session_id, texto, created_by) VALUES (p_session, v_t, auth.uid()) RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id);
END $$;

-- ── ADMIN or FERIA: annul a load row (FERIA: only its own). p_tipo MERMA | PROMO_USO | PROMO | GASTO | VENTA ─
CREATE FUNCTION feria_anular(p_tipo TEXT, p_id TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_role    TEXT := feria_actor();
  v_uid     UUID := auth.uid();
  v_session UUID;
  v_by      UUID;
  v_done    TIMESTAMPTZ;
  v_s       sales_session;
BEGIN
  BEGIN
    CASE p_tipo
      WHEN 'MERMA' THEN SELECT sales_session_id, created_by, anulada_at INTO v_session, v_by, v_done FROM feria_merma WHERE id = p_id::BIGINT;
      WHEN 'GASTO' THEN SELECT sales_session_id, created_by, anulada_at INTO v_session, v_by, v_done FROM feria_gasto WHERE id = p_id::BIGINT;
      WHEN 'VENTA' THEN SELECT sales_session_id, created_by, anulada_at INTO v_session, v_by, v_done FROM feria_venta WHERE id = p_id::UUID;
      WHEN 'PROMO' THEN SELECT sales_session_id, created_by, anulada_at INTO v_session, v_by, v_done FROM feria_promo WHERE id = p_id::UUID;
      WHEN 'PROMO_USO' THEN SELECT pm.sales_session_id, u.created_by, u.anulada_at INTO v_session, v_by, v_done
                              FROM feria_promo_uso u JOIN feria_promo pm ON pm.id = u.promo_id WHERE u.id = p_id::BIGINT;
      ELSE RAISE EXCEPTION 'INVALID_TYPE';
    END CASE;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END;
  IF v_session IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;
  IF v_done IS NOT NULL THEN
    RETURN jsonb_build_object('replayed', true);
  END IF;
  IF v_role = 'FERIA' AND v_by IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'FORBIDDEN: only what you loaded';
  END IF;
  v_s := feria_abierta(v_session);
  CASE p_tipo
    WHEN 'MERMA' THEN UPDATE feria_merma SET anulada_at = now(), anulada_by = v_uid WHERE id = p_id::BIGINT;
    WHEN 'GASTO' THEN UPDATE feria_gasto SET anulada_at = now(), anulada_by = v_uid WHERE id = p_id::BIGINT;
    WHEN 'VENTA' THEN UPDATE feria_venta SET anulada_at = now(), anulada_by = v_uid WHERE id = p_id::UUID;
    WHEN 'PROMO' THEN UPDATE feria_promo SET anulada_at = now(), anulada_by = v_uid WHERE id = p_id::UUID;
    WHEN 'PROMO_USO' THEN UPDATE feria_promo_uso SET anulada_at = now(), anulada_by = v_uid WHERE id = p_id::BIGINT;
  END CASE;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, performed_by)
  VALUES ('sales_session', v_session::TEXT, 'FERIA_ANULAR', jsonb_build_object('tipo', p_tipo, 'id', p_id), v_uid);
  RETURN jsonb_build_object('replayed', false);
END $$;

-- ── ADMIN: the category of a declared expense, before the closing ───────────
CREATE FUNCTION feria_cambiar_categoria_gasto(p_gasto_id BIGINT, p_category UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_g feria_gasto;
  v_s sales_session;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  SELECT * INTO v_g FROM feria_gasto WHERE id = p_gasto_id;
  IF NOT FOUND OR v_g.anulada_at IS NOT NULL THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;
  v_s := feria_abierta(v_g.sales_session_id);
  IF NOT EXISTS (SELECT 1 FROM expense_category WHERE id = p_category AND activo) THEN
    RAISE EXCEPTION 'CATEGORY_NOT_FOUND';
  END IF;
  UPDATE feria_gasto SET expense_category_id = p_category WHERE id = p_gasto_id;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, performed_by)
  VALUES ('feria_gasto', p_gasto_id::TEXT, 'FERIA_GASTO_CATEGORIA', jsonb_build_object('expense_category_id', v_g.expense_category_id),
          jsonb_build_object('expense_category_id', p_category), auth.uid());
  RETURN jsonb_build_object('id', p_gasto_id);
END $$;

-- ── ADMIN or FERIA: the ferias (FERIA: only the open ones) ──────────────────
CREATE FUNCTION feria_sesiones(p_desde DATE DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_role TEXT := feria_actor();
BEGIN
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'id', s.id, 'fecha', s.session_date, 'lugar', s.location, 'estado', s.estado, 'etiqueta', feria_etiqueta(s.session_date),
             'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('producto_id', i.producto_id, 'nombre', p.nombre, 'cargado', i.cargado) ORDER BY p.nombre), '[]'::jsonb)
                         FROM feria_item i JOIN products p ON p.id = i.producto_id WHERE i.sales_session_id = s.id AND i.cargado > 0),
             'cierre', CASE WHEN v_role = 'ADMIN' THEN (SELECT jsonb_build_object('id', c.id, 'esperado', c.esperado, 'diferencia', c.diferencia,
                                                                                   'total_vendido', c.esperado + (c.resumen->>'importe_clientes')::NUMERIC,
                                                                                   'merma_alerta', (c.resumen->>'merma_alerta')::BOOLEAN)
                                                         FROM feria_cierre c WHERE c.sales_session_id = s.id AND c.estado = 'VIGENTE') END)
           ORDER BY s.session_date DESC, s.created_at DESC)
      FROM sales_session s
     WHERE s.feria_v2 AND (v_role = 'ADMIN' OR s.estado = 'OPEN')
       AND (p_desde IS NULL OR s.session_date >= p_desde OR s.estado = 'OPEN')), '[]'::jsonb);
END $$;

-- ── ADMIN or FERIA: everything loaded in a feria (FERIA: only an open one; no expected money, no closing) ─
CREATE FUNCTION feria_detalle(p_session UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_role TEXT := feria_actor();
  v_s    sales_session;
BEGIN
  SELECT * INTO v_s FROM sales_session WHERE id = p_session;
  IF NOT FOUND OR NOT v_s.feria_v2 OR (v_role = 'FERIA' AND v_s.estado <> 'OPEN') THEN
    RAISE EXCEPTION 'FERIA_NOT_FOUND';
  END IF;
  RETURN jsonb_build_object(
    'id', v_s.id, 'fecha', v_s.session_date, 'lugar', v_s.location, 'estado', v_s.estado, 'etiqueta', feria_etiqueta(v_s.session_date),
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('producto_id', i.producto_id, 'nombre', p.nombre, 'cargado', i.cargado, 'precio', i.precio) ORDER BY p.nombre), '[]'::jsonb)
                FROM feria_item i JOIN products p ON p.id = i.producto_id WHERE i.sales_session_id = p_session),
    'promos', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'id', pm.id, 'descripcion', pm.descripcion, 'precio', pm.precio, 'en_feria', pm.en_feria, 'anulada', pm.anulada_at IS NOT NULL,
                 'created_at', pm.created_at, 'created_by', pm.created_by,
                 'por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = pm.created_by),
                 'items', (SELECT jsonb_agg(jsonb_build_object('producto_id', pi.producto_id, 'nombre', p.nombre, 'cantidad', pi.cantidad) ORDER BY p.nombre)
                             FROM feria_promo_item pi JOIN products p ON p.id = pi.producto_id WHERE pi.promo_id = pm.id),
                 'usos', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'veces', u.veces, 'anulada', u.anulada_at IS NOT NULL, 'created_at', u.created_at,
                                   'created_by', u.created_by,
                                   'por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = u.created_by))
                                   ORDER BY u.created_at), '[]'::jsonb) FROM feria_promo_uso u WHERE u.promo_id = pm.id)) ORDER BY pm.created_at), '[]'::jsonb)
                 FROM feria_promo pm WHERE pm.sales_session_id = p_session),
    'mermas', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'producto_id', m.producto_id, 'nombre', p.nombre, 'cantidad', m.cantidad, 'motivo', m.motivo,
                 'anulada', m.anulada_at IS NOT NULL, 'created_at', m.created_at, 'created_by', m.created_by,
                 'por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = m.created_by)) ORDER BY m.created_at), '[]'::jsonb)
                 FROM feria_merma m JOIN products p ON p.id = m.producto_id WHERE m.sales_session_id = p_session),
    'gastos', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'expense_category_id', g.expense_category_id, 'categoria', ec.nombre, 'concepto', g.concepto,
                 'importe', g.importe, 'anulada', g.anulada_at IS NOT NULL, 'created_at', g.created_at, 'created_by', g.created_by,
                 'por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = g.created_by)) ORDER BY g.created_at), '[]'::jsonb)
                 FROM feria_gasto g JOIN expense_category ec ON ec.id = g.expense_category_id WHERE g.sales_session_id = p_session),
    'ventas', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'cliente_id', v.cliente_id, 'cliente', cl.nombre, 'pago', v.pago,
                 'anulada', v.anulada_at IS NOT NULL, 'created_at', v.created_at, 'created_by', v.created_by,
                 'por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = v.created_by),
                 'total', (SELECT sum(round(l.cantidad * l.precio, 2)) FROM feria_venta_linea l WHERE l.venta_id = v.id),
                 'lineas', (SELECT jsonb_agg(jsonb_build_object('producto_id', l.producto_id, 'nombre', p.nombre, 'cantidad', l.cantidad, 'precio', l.precio,
                                     'precio_sugerido', l.precio_sugerido, 'precio_cambiado', l.precio_sugerido IS DISTINCT FROM l.precio) ORDER BY p.nombre)
                              FROM feria_venta_linea l JOIN products p ON p.id = l.producto_id WHERE l.venta_id = v.id)) ORDER BY v.created_at), '[]'::jsonb)
                 FROM feria_venta v JOIN clients cl ON cl.id = v.cliente_id WHERE v.sales_session_id = p_session),
    'novedades', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'texto', n.texto, 'created_at', n.created_at,
                 'por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = n.created_by)) ORDER BY n.created_at), '[]'::jsonb)
                 FROM feria_novedad n WHERE n.sales_session_id = p_session),
    'clientes', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'nombre', c.nombre) ORDER BY c.nombre), '[]'::jsonb)
                   FROM clients c WHERE c.activo AND c.nombre <> 'CONSUMIDOR FINAL'),
    'categorias', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', ec.id, 'nombre', ec.nombre) ORDER BY ec.nombre), '[]'::jsonb)
                     FROM expense_category ec WHERE ec.activo),
    'cierres', CASE WHEN v_role = 'ADMIN' THEN (SELECT coalesce(jsonb_agg(to_jsonb(c) - 'idempotency_key' ORDER BY c.created_at), '[]'::jsonb)
                                                  FROM feria_cierre c WHERE c.sales_session_id = p_session) END,
    'yo', auth.uid());
END $$;

-- ── ADMIN or FERIA: the price offered to a client for each product of the feria ─
CREATE FUNCTION feria_precios_cliente(p_session UUID, p_cliente UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM feria_actor();
  RETURN (SELECT coalesce(jsonb_object_agg(i.producto_id::TEXT, feria_precio_cliente(p_session, p_cliente, i.producto_id)), '{}'::jsonb)
            FROM feria_item i WHERE i.sales_session_id = p_session);
END $$;

-- ── ADMIN: preview of the closing ───────────────────────────────────────────
CREATE FUNCTION feria_cierre_preview(p_session UUID, p_devueltos JSONB, p_counted NUMERIC, p_float NUMERIC DEFAULT 0)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM sales_session WHERE id = p_session AND feria_v2 AND estado = 'OPEN') THEN
    RAISE EXCEPTION 'FERIA_CERRADA: the feria is not open';
  END IF;
  RETURN feria_calc(p_session, p_devueltos, p_counted, p_float);
END $$;

-- ── ADMIN: close the feria ──────────────────────────────────────────────────
CREATE FUNCTION feria_cerrar(p_session UUID, p_devueltos JSONB, p_counted NUMERIC, p_float NUMERIC, p_cash_account_id UUID, p_idempotency_key TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid      UUID := auth.uid();
  v_prev     feria_cierre;
  v_s        sales_session;
  v_calc     JSONB;
  v_id       UUID := gen_random_uuid();
  v_cf       UUID;
  v_at       TIMESTAMPTZ;
  v_label    TEXT;
  v_pedido   UUID;
  v_public   UUID;
  l          JSONB;
  v          RECORD;
  g          RECORD;
  v_total    NUMERIC;
  v_ref      UUID;
  v_esperado NUMERIC;
  v_mp       NUMERIC;
  v_cash_col NUMERIC;
  v_decl     NUMERIC;
  v_adj      NUMERIC;
  v_op       BIGINT;
  v_r        JSONB;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 100 characters';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('feria_cerrar:' || p_idempotency_key, 0));
  SELECT * INTO v_prev FROM feria_cierre WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object('replayed', true, 'cierre_id', v_prev.id, 'esperado', v_prev.esperado, 'diferencia', v_prev.diferencia);
  END IF;
  v_s := feria_abierta(p_session);
  IF NOT EXISTS (SELECT 1 FROM financial_account WHERE id = p_cash_account_id AND activo AND account_type::TEXT <> 'EXTERNAL_SERVICE') THEN
    RAISE EXCEPTION 'CASH_ACCOUNT_INVALID';
  END IF;
  SELECT id INTO v_cf FROM clients WHERE nombre = 'CONSUMIDOR FINAL' AND activo;
  IF v_cf IS NULL THEN
    RAISE EXCEPTION 'CONSUMIDOR_FINAL_MISSING';
  END IF;

  v_calc := feria_calc(p_session, p_devueltos, p_counted, p_float);
  v_esperado := (v_calc->>'esperado')::NUMERIC;
  v_mp := (v_calc->>'mp_feria')::NUMERIC;
  v_at := (v_s.session_date + TIME '12:00') AT TIME ZONE 'America/Argentina/Buenos_Aires';
  v_label := feria_etiqueta(v_s.session_date);

  INSERT INTO feria_cierre (id, sales_session_id, fecha, cash_account_id, opening_float, counted_cash, efectivo_clientes, gastos, mp_ingresos,
         mp_descontado, mp_feria, esperado, efectivo_publico, diferencia, resumen, idempotency_key, created_by)
  VALUES (v_id, p_session, v_s.session_date, p_cash_account_id, (v_calc->>'fondo_inicial')::NUMERIC, p_counted,
          (v_calc->>'efectivo_clientes')::NUMERIC, (v_calc->>'gastos')::NUMERIC, (v_calc->>'mp_ingresos')::NUMERIC,
          (v_calc->>'mp_descontado')::NUMERIC, v_mp, v_esperado, (v_calc->>'efectivo_publico')::NUMERIC, (v_calc->>'diferencia')::NUMERIC,
          v_calc, p_idempotency_key, v_uid);

  -- the public sale
  IF v_esperado > 0 THEN
    INSERT INTO pedidos (cliente_id, estado, sales_session_id, is_aggregated_retail, created_by, updated_by)
    VALUES (v_cf, 'PENDING', p_session, true, v_uid, v_uid) RETURNING id INTO v_public;
    FOR l IN SELECT * FROM jsonb_array_elements(v_calc->'lineas') LOOP
      INSERT INTO pedido_lineas (pedido_id, producto_id, cantidad, precio_unitario, producto_nombre, created_by)
      VALUES (v_public, (l->>'producto_id')::UUID, (l->>'cantidad')::NUMERIC, (l->>'precio')::NUMERIC, left(l->>'nombre', 255), v_uid);
    END LOOP;
    PERFORM deliver_order(v_public, v_at, v_label || ': venta al público');
    INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid) VALUES (v_id, 'PEDIDO', v_public);
  END IF;

  -- the sales to registered clients
  FOR v IN SELECT * FROM feria_venta WHERE sales_session_id = p_session AND anulada_at IS NULL ORDER BY created_at, id LOOP
    INSERT INTO pedidos (cliente_id, estado, sales_session_id, created_by, updated_by)
    VALUES (v.cliente_id, 'PENDING', p_session, v_uid, v_uid) RETURNING id INTO v_pedido;
    INSERT INTO pedido_lineas (pedido_id, producto_id, cantidad, precio_unitario, producto_nombre, created_by)
    SELECT v_pedido, fl.producto_id, fl.cantidad, fl.precio, p.nombre, v_uid
      FROM feria_venta_linea fl JOIN products p ON p.id = fl.producto_id WHERE fl.venta_id = v.id;
    PERFORM deliver_order(v_pedido, v_at, v_label || ': venta a cliente');
    INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid) VALUES (v_id, 'PEDIDO', v_pedido);
    SELECT sum(round(cantidad * precio, 2)) INTO v_total FROM feria_venta_linea WHERE venta_id = v.id;
    IF v.pago = 'EFECTIVO' THEN
      v_ref := (register_collection(v.cliente_id, v_total, 'CASH', 'FERIA:' || v_id || ':V:' || v.id, v_s.session_date, p_cash_account_id,
                                    p_session, v_label || ': cobro en la feria') ->> 'collection_id')::UUID;
      INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid, monto) VALUES (v_id, 'COBRO', v_ref, v_total);
    ELSIF v.pago = 'MP' THEN
      v_ref := (declared_collection_new(v.cliente_id, v_total, v_s.session_date, v_label || ': pagó por Mercado Pago',
                                        'FERIA:' || v_id || ':VMP:' || v.id) ->> 'declared_collection_id')::UUID;
      INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid, monto) VALUES (v_id, 'DECLARADO', v_ref, v_total);
    END IF;
  END LOOP;

  -- the public money: Mercado Pago (declared, no money) and cash; the rest of the real cash is the difference
  v_decl := least(v_mp, v_esperado);
  v_cash_col := greatest(v_esperado - v_mp, 0);
  IF v_decl > 0 THEN
    v_ref := (declared_collection_new(v_cf, v_decl, v_s.session_date, v_label || ': Mercado Pago', 'FERIA:' || v_id || ':PMP') ->> 'declared_collection_id')::UUID;
    INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid, monto) VALUES (v_id, 'DECLARADO', v_ref, v_decl);
  END IF;
  IF v_cash_col > 0 THEN
    v_ref := (register_collection(v_cf, v_cash_col, 'CASH', 'FERIA:' || v_id || ':P', v_s.session_date, p_cash_account_id,
                                  p_session, v_label || ': ventas en efectivo') ->> 'collection_id')::UUID;
    INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid, monto) VALUES (v_id, 'COBRO', v_ref, v_cash_col);
  END IF;
  v_adj := (v_calc->>'efectivo_publico')::NUMERIC - v_cash_col;
  IF v_adj <> 0 THEN
    INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
    VALUES ('ADJUSTMENT', v_s.session_date, 'FERIA:' || v_id || ':DIF', 'feria_cierre', v_id::TEXT, v_label || ': diferencia de caja', v_uid)
    RETURNING id INTO v_op;
    INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
    VALUES (v_op, p_cash_account_id, v_adj, v_s.session_date, v_uid);
    INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_op, monto) VALUES (v_id, 'AJUSTE', v_op, v_adj);
  END IF;

  -- the expenses: casual purchases paid in cash from the cash account, each in its category
  FOR g IN SELECT * FROM feria_gasto WHERE sales_session_id = p_session AND anulada_at IS NULL ORDER BY created_at, id LOOP
    v_r := register_casual_purchase(
      p_economic_date => v_s.session_date, p_amount_net => g.importe, p_amount_total => g.importe, p_expense_category_id => g.expense_category_id,
      p_concept => left(g.concepto, 255)::VARCHAR, p_nature => 'OPERATING', p_paid_from_account_id => p_cash_account_id, p_payment_method => 'CASH',
      p_idempotency_key => ('FERIA:' || v_id || ':G:' || g.id)::VARCHAR, p_reason => v_label);
    INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid, ref_op, monto)
    VALUES (v_id, 'GASTO', (v_r->>'purchase_id')::UUID, (v_r->>'payment_operation_id')::BIGINT, g.importe);
  END LOOP;

  UPDATE feria_cierre SET public_pedido_id = v_public WHERE id = v_id;
  UPDATE sales_session SET estado = 'CLOSED', closed_at = now(), closed_by = v_uid, aggregated_pedido_id = v_public WHERE id = p_session;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, performed_by)
  VALUES ('feria_cierre', v_id::TEXT, 'FERIA_CERRAR',
          jsonb_build_object('sales_session_id', p_session, 'esperado', v_esperado, 'mp_feria', v_mp, 'diferencia', v_calc->'diferencia',
                             'efectivo_contado', p_counted, 'cash_account_id', p_cash_account_id), v_uid);
  RETURN v_calc || jsonb_build_object('replayed', false, 'cierre_id', v_id);
END $$;

-- ── ADMIN: reopen a closed feria (every effect compensated; the closing stays as ANULADO) ─
CREATE FUNCTION feria_reabrir(p_session UUID, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_rsn   TEXT := nullif(btrim(p_reason), '');
  v_s     sales_session;
  v_c     feria_cierre;
  e       feria_cierre_efecto;
  v_o     pedidos;
  v_total NUMERIC;
  v_op    BIGINT;
  v_col   collections;
  v_led   client_ledger;
  v_now   TIMESTAMPTZ := now();
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF v_rsn IS NULL THEN
    RAISE EXCEPTION 'REASON_REQUIRED';
  END IF;
  SELECT * INTO v_s FROM sales_session WHERE id = p_session FOR UPDATE;
  IF NOT FOUND OR NOT v_s.feria_v2 THEN
    RAISE EXCEPTION 'FERIA_NOT_FOUND';
  END IF;
  SELECT * INTO v_c FROM feria_cierre WHERE sales_session_id = p_session AND estado = 'VIGENTE' FOR UPDATE;
  IF v_s.estado <> 'CLOSED' OR NOT FOUND THEN
    RAISE EXCEPTION 'FERIA_ABIERTA: the feria is not closed';
  END IF;
  PERFORM assert_period_open(v_s.session_date);

  -- money first, then the expenses, the adjustment and the orders
  FOR e IN SELECT * FROM feria_cierre_efecto WHERE cierre_id = v_c.id
            ORDER BY CASE tipo WHEN 'COBRO' THEN 1 WHEN 'DECLARADO' THEN 2 WHEN 'GASTO' THEN 3 WHEN 'AJUSTE' THEN 4 ELSE 5 END, id LOOP
    CASE e.tipo
      WHEN 'COBRO' THEN
        -- a Feria collection is never annulled from Cobros (FERIA_COLLECTION): compensated here, as rectify_feria_closing does
        SELECT * INTO v_col FROM collections WHERE id = e.ref_uuid;
        SELECT * INTO v_led FROM client_ledger WHERE source_entity_type = 'collections' AND source_entity_id = v_col.id::TEXT AND movement_type = 'COLLECTION';
        INSERT INTO client_ledger (cliente_id, movement_type, signed_amount, effective_date, ledger_client_name, source_entity_type, source_entity_id,
               reversal_of_id, reason, created_by)
        VALUES (v_col.cliente_id, 'REVERSAL', -v_led.signed_amount, v_s.session_date, v_led.ledger_client_name, 'feria_cierre', v_c.id::TEXT,
                v_led.id, 'Feria reabierta: ' || v_rsn, v_uid);
        INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
        VALUES ('ADJUSTMENT', v_s.session_date, 'FERIA-RE:' || e.id, 'feria_cierre', v_c.id::TEXT, 'Feria reabierta: reversión de cobro', v_uid)
        RETURNING id INTO v_op;
        INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
        VALUES (v_op, v_col.financial_account_id, -v_col.amount, v_s.session_date, v_uid);
      WHEN 'DECLARADO' THEN
        PERFORM reverse_declared_collection(e.ref_uuid, 'Feria reabierta: ' || v_rsn, 'FERIA-RE:' || e.id);
      WHEN 'GASTO' THEN
        -- an expense the owner already annulled in Caja stays as it is
        IF NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = purchase_chain_root(e.ref_uuid)) THEN
          PERFORM reverse_expense_payment(e.ref_uuid, e.ref_op, 'Feria reabierta: ' || v_rsn, ('FERIA-RE:' || e.id)::VARCHAR);
          PERFORM annul_expense(e.ref_uuid, 'Feria reabierta: ' || v_rsn, ('FERIA-RE-ANUL:' || e.id)::VARCHAR, v_s.session_date);
        END IF;
      WHEN 'AJUSTE' THEN
        INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
        VALUES ('ADJUSTMENT', v_s.session_date, 'FERIA-RE:' || e.id, 'feria_cierre', v_c.id::TEXT, 'Feria reabierta: ' || v_rsn, v_uid)
        RETURNING id INTO v_op;
        INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
        VALUES (v_op, v_c.cash_account_id, -e.monto, v_s.session_date, v_uid);
      WHEN 'PEDIDO' THEN
        SELECT * INTO v_o FROM pedidos WHERE id = e.ref_uuid FOR UPDATE;
        IF v_o.estado = 'DELIVERED' THEN
          SELECT coalesce(sum(signed_amount), 0) INTO v_total FROM client_ledger WHERE source_entity_type = 'pedido' AND source_entity_id = v_o.id::TEXT;
          IF v_total <> 0 THEN
            INSERT INTO client_ledger (cliente_id, movement_type, signed_amount, effective_date, ledger_client_name, source_entity_type, source_entity_id,
                   reason, created_by)
            VALUES (v_o.cliente_id, 'REVERSAL', -v_total, v_o.delivered_date, (SELECT nombre FROM clients WHERE id = v_o.cliente_id),
                    'pedido', v_o.id::TEXT, 'Feria reabierta: ' || v_rsn, v_uid);
          END IF;
          UPDATE pedidos SET estado = 'CANCELLED', cancelled_at = v_now, cancelled_date = (v_now AT TIME ZONE 'America/Argentina/Buenos_Aires')::DATE,
                 voided_by = v_uid, void_reason = 'Feria reabierta: ' || v_rsn, updated_at = v_now, updated_by = v_uid
           WHERE id = v_o.id;
        END IF;
    END CASE;
  END LOOP;

  UPDATE feria_cierre SET estado = 'ANULADO', anulado_at = v_now, anulado_by = v_uid, motivo_anulacion = v_rsn WHERE id = v_c.id;
  UPDATE sales_session SET estado = 'OPEN', closed_at = NULL, closed_by = NULL, aggregated_pedido_id = NULL WHERE id = p_session;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, reason, performed_by)
  VALUES ('feria_cierre', v_c.id::TEXT, 'FERIA_REABRIR', jsonb_build_object('esperado', v_c.esperado, 'diferencia', v_c.diferencia), v_rsn, v_uid);
  RETURN jsonb_build_object('sales_session_id', p_session, 'cierre_anulado', v_c.id);
END $$;

-- ── ADMIN: report by feria and product, from the current closings ───────────
CREATE FUNCTION feria_reporte(p_from DATE, p_to DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
    RAISE EXCEPTION 'INVALID_RANGE';
  END IF;
  RETURN (
    WITH c AS (SELECT * FROM feria_cierre WHERE estado = 'VIGENTE' AND fecha BETWEEN p_from AND p_to),
    pr AS (SELECT c.id AS cierre_id, (x->>'producto_id')::UUID AS producto_id, x->>'nombre' AS nombre, (x->>'cargado')::NUMERIC AS cargado,
                  (x->>'devuelto')::NUMERIC AS devuelto, (x->>'merma')::NUMERIC AS merma, (x->>'clientes')::NUMERIC AS clientes,
                  (x->>'importe_clientes')::NUMERIC AS importe_clientes, (x->>'publico')::NUMERIC AS publico,
                  coalesce((SELECT sum((l->>'subtotal')::NUMERIC) FROM jsonb_array_elements(c.resumen->'lineas') l WHERE l->>'producto_id' = x->>'producto_id'), 0) AS importe_publico
             FROM c CROSS JOIN LATERAL jsonb_array_elements(c.resumen->'productos') x),
    tot AS (SELECT producto_id, min(nombre) AS nombre, sum(cargado) AS cargado, sum(devuelto) AS devuelto, sum(merma) AS merma, sum(clientes) AS clientes,
                   sum(publico) AS publico, sum(importe_publico) AS importe_publico, sum(importe_clientes) AS importe_clientes
              FROM pr GROUP BY producto_id)
    SELECT jsonb_build_object(
      'ferias', coalesce((SELECT jsonb_agg(jsonb_build_object(
                  'cierre_id', c.id, 'sales_session_id', c.sales_session_id, 'fecha', c.fecha, 'etiqueta', feria_etiqueta(c.fecha),
                  'esperado', c.esperado, 'diferencia', c.diferencia, 'mp_feria', c.mp_feria, 'gastos', c.gastos,
                  'merma_alerta', (c.resumen->>'merma_alerta')::BOOLEAN,
                  'productos', (SELECT jsonb_agg(jsonb_build_object('producto_id', pr.producto_id, 'nombre', pr.nombre, 'cargado', pr.cargado, 'merma', pr.merma,
                                   'merma_pct', CASE WHEN pr.cargado > 0 THEN round(pr.merma * 100 / pr.cargado, 1) ELSE 0 END,
                                   'merma_alerta', pr.cargado > 0 AND pr.merma * 100 / pr.cargado > 3,
                                   'publico', pr.publico, 'clientes', pr.clientes, 'vendido', pr.publico + pr.clientes,
                                   'importe', pr.importe_publico + pr.importe_clientes,
                                   'precio_promedio', CASE WHEN pr.publico + pr.clientes > 0 THEN round((pr.importe_publico + pr.importe_clientes) / (pr.publico + pr.clientes), 2) END)
                                   ORDER BY pr.nombre) FROM pr WHERE pr.cierre_id = c.id)) ORDER BY c.fecha DESC) FROM c), '[]'::jsonb),
      'productos', coalesce((SELECT jsonb_agg(jsonb_build_object('producto_id', t.producto_id, 'nombre', t.nombre, 'cargado', t.cargado, 'merma', t.merma,
                  'merma_pct', CASE WHEN t.cargado > 0 THEN round(t.merma * 100 / t.cargado, 1) ELSE 0 END,
                  'merma_alerta', t.cargado > 0 AND t.merma * 100 / t.cargado > 3,
                  'publico', t.publico, 'clientes', t.clientes, 'vendido', t.publico + t.clientes, 'importe', t.importe_publico + t.importe_clientes,
                  'precio_promedio', CASE WHEN t.publico + t.clientes > 0 THEN round((t.importe_publico + t.importe_clientes) / (t.publico + t.clientes), 2) END)
                  ORDER BY t.nombre) FROM tot t), '[]'::jsonb),
      'diferencia_total', (SELECT coalesce(sum(diferencia), 0) FROM c),
      'ferias_cerradas', (SELECT count(*) FROM c))
  );
END $$;

-- ── ADMIN: the «Encargado feria» profile of a user created in Supabase Auth ─
CREATE FUNCTION feria_alta_encargada(p_email TEXT, p_nombre TEXT DEFAULT NULL, p_apellido TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_email TEXT := lower(btrim(coalesce(p_email, '')));
  v_id    UUID;
  v_prof  perfiles;
  v_n     TEXT := nullif(btrim(p_nombre), '');
  v_a     TEXT := nullif(btrim(p_apellido), '');
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  SELECT id INTO v_id FROM auth.users WHERE lower(email) = v_email;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'AUTH_USER_NOT_FOUND: create the user in Supabase (Authentication → Add user) first';
  END IF;
  SELECT * INTO v_prof FROM perfiles WHERE id = v_id;
  IF FOUND THEN
    IF v_prof.rol_type::TEXT <> 'FERIA' THEN
      RAISE EXCEPTION 'PROFILE_EXISTS: that user already has another role';
    END IF;
    UPDATE perfiles SET activo = true, nombre = coalesce(v_n, nombre), apellido = coalesce(v_a, apellido), updated_at = now() WHERE id = v_id;
  ELSE
    INSERT INTO perfiles (id, email, rol_type, activo, nombre, apellido) VALUES (v_id, v_email, 'FERIA', true, v_n, v_a);
  END IF;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, performed_by)
  VALUES ('perfiles', v_id::TEXT, 'FERIA_ALTA_ENCARGADA', jsonb_build_object('email', v_email), v_uid);
  RETURN jsonb_build_object('id', v_id, 'email', v_email);
END $$;

CREATE FUNCTION feria_baja_encargada(p_profile_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  UPDATE perfiles SET activo = false, updated_at = now() WHERE id = p_profile_id AND rol_type::TEXT = 'FERIA';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: no «Encargado feria» profile with that id';
  END IF;
  INSERT INTO audit_events (entity_type, entity_id, action, performed_by)
  VALUES ('perfiles', p_profile_id::TEXT, 'FERIA_BAJA_ENCARGADA', auth.uid());
  RETURN jsonb_build_object('id', p_profile_id);
END $$;

-- ADMIN: the «Encargado feria» profiles
CREATE FUNCTION feria_encargadas()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'email', email, 'nombre', nombre, 'apellido', apellido, 'activo', activo) ORDER BY email), '[]'::jsonb)
            FROM perfiles WHERE rol_type::TEXT = 'FERIA');
END $$;

DO $g$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['feria_abrir(date,text,jsonb,jsonb,text)', 'feria_guardar_carga(uuid,jsonb,jsonb)',
                           'feria_cargar_merma(uuid,uuid,numeric,text,text)', 'feria_cargar_promo(uuid,uuid,jsonb,integer,text)',
                           'feria_cargar_gasto(uuid,uuid,text,numeric,text)', 'feria_cargar_venta(uuid,uuid,text,jsonb,text)',
                           'feria_cargar_novedad(uuid,text)', 'feria_anular(text,text)', 'feria_cambiar_categoria_gasto(bigint,uuid)',
                           'feria_sesiones(date)', 'feria_detalle(uuid)', 'feria_precios_cliente(uuid,uuid)',
                           'feria_cierre_preview(uuid,jsonb,numeric,numeric)', 'feria_cerrar(uuid,jsonb,numeric,numeric,uuid,text)',
                           'feria_reabrir(uuid,text)', 'feria_reporte(date,date)', 'feria_alta_encargada(text,text,text)',
                           'feria_baja_encargada(uuid)', 'feria_encargadas()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $g$;

-- ── P&L: «Diferencia de caja» of the current V2 closings ────────────────────
-- pnl_line_item (0152 body; [0153] marks the Feria V2 line)
CREATE OR REPLACE VIEW pnl_line_item
WITH (security_invoker = true)
AS
SELECT u.bucket, u.business_date, date_trunc('month', u.business_date)::DATE AS period,
       u.signed_amount, u.source_entity_type, u.source_entity_id,
       u.expense_category_id, u.nature, u.project_id, u.description
FROM (
  SELECT 'VENTAS_NETAS'::TEXT AS bucket, p.delivered_date AS business_date,
         SUM(l.subtotal)::NUMERIC(15,2) AS signed_amount,
         'pedidos'::TEXT AS source_entity_type, p.id::TEXT AS source_entity_id,
         NULL::UUID AS expense_category_id, NULL::purchase_nature AS nature, NULL::UUID AS project_id,
         c.nombre::TEXT AS description
    FROM pedidos p
    JOIN pedido_lineas l ON l.pedido_id = p.id AND l.is_current
    JOIN clients c ON c.id = p.cliente_id
   WHERE p.estado = 'DELIVERED'
   GROUP BY p.id, p.delivered_date, c.nombre

  UNION ALL
  SELECT CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END,
         pu.economic_date, -pu.amount_total,
         'purchases', pu.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         coalesce(pu.subcategory, ec.nombre)::TEXT
    FROM purchases pu
    JOIN expense_category ec ON ec.id = pu.expense_category_id
   WHERE pu.is_current AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = purchase_chain_root(pu.id))
     -- [0126] feed ingredients and feed freight are stock, not expense, from feed_cost_start()
     AND NOT ((ec.feed_ingredient_id IS NOT NULL OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())

  UNION ALL
  -- [0139] the rounding of a Mercado Pago link (the movement paid up to $1 more / less than the expense): part of THAT expense — same
  -- bucket, category, nature, date and exclusions (owner 2026-11-25: «la diferencia va al gasto», no other category)
  SELECT CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END,
         pu.economic_date, -s.rounding,
         'purchase_mp_rounding', s.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         (coalesce(pu.subcategory, ec.nombre) || ' (redondeo del pago Mercado Pago)')::TEXT
    FROM purchase_mp_settlement s
    JOIN purchases pu ON pu.is_current AND purchase_chain_root(pu.id) = s.purchase_root_id
    JOIN expense_category ec ON ec.id = pu.expense_category_id
   WHERE s.rounding <> 0
     AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = s.purchase_root_id)
     AND NOT ((ec.feed_ingredient_id IS NOT NULL OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())

  UNION ALL
  SELECT CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END,
         f.economic_date, -fa.allocated_amount,
         'freight_allocation', fa.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         coalesce(f.document_ref, 'flete asignado')::TEXT
    FROM freight_allocation fa
    JOIN freight f ON f.id = fa.freight_id AND f.is_current
    JOIN purchases pu ON pu.id = fa.purchase_id
    JOIN expense_category ec ON ec.id = pu.expense_category_id
   -- [0126] freight allocated to a feed-ingredient purchase follows the purchase
   WHERE NOT ((ec.feed_ingredient_id IS NOT NULL OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())

  UNION ALL
  SELECT CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END,
         f.economic_date,
         -(f.amount - COALESCE((SELECT SUM(fa.allocated_amount) FROM freight_allocation fa WHERE fa.freight_id = f.id), 0)),
         'freight', f.id::TEXT, f.expense_category_id, NULL::purchase_nature, NULL::UUID,
         coalesce(f.document_ref, ec.nombre)::TEXT
    FROM freight f
    JOIN expense_category ec ON ec.id = f.expense_category_id
   WHERE f.is_current
     AND f.amount - COALESCE((SELECT SUM(fa.allocated_amount) FROM freight_allocation fa WHERE fa.freight_id = f.id), 0) <> 0
     -- [0126] unallocated freight of a feed-freight category is not expense either
     AND NOT (ec.is_feed_freight AND f.economic_date >= feed_cost_start())

  UNION ALL
  SELECT CASE e.event_type WHEN 'WITHDRAWAL' THEN 'RETIROS'
                           ELSE CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END END,
         e.event_date, -e.amount,
         'sales_session_cash_event', e.id::TEXT, e.expense_category_id, NULL::purchase_nature, NULL::UUID,
         e.reason
    FROM sales_session_cash_event e
    LEFT JOIN expense_category ec ON ec.id = e.expense_category_id
   WHERE e.event_type IN ('EXPENSE', 'WITHDRAWAL')

  UNION ALL
  -- [ADR-016] summarized Feria closing, current version: the aggregate expense, once, by its category class
  SELECT CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END,
         sc.closing_date, -sc.expenses,
         'sales_session_closing', sc.id::TEXT, sc.expense_category_id, NULL::purchase_nature, NULL::UUID,
         'Gastos de Feria'::TEXT
    FROM sales_session_closing sc
    JOIN expense_category ec ON ec.id = sc.expense_category_id
   WHERE sc.is_current AND sc.expenses <> 0

  UNION ALL
  -- [ADR-016] "Diferencia de caja": counted − expected, current version, once (overage > 0, shortage < 0)
  SELECT 'DIFERENCIA_CAJA',
         sc.closing_date, sc.counted_cash - (sc.opening_float + sc.cash_sales - sc.expenses),
         'sales_session_closing', sc.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         'Diferencia de caja (Feria)'::TEXT
    FROM sales_session_closing sc
   WHERE sc.is_current AND sc.counted_cash - (sc.opening_float + sc.cash_sales - sc.expenses) <> 0

  UNION ALL
  -- [0153] Feria V2: «Diferencia de caja» of the current closing (real − expected; shortage < 0)
  SELECT 'DIFERENCIA_CAJA', fc.fecha, fc.diferencia,
         'feria_cierre', fc.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('Diferencia de caja (' || feria_etiqueta(fc.fecha) || ')')::TEXT
    FROM feria_cierre fc
   WHERE fc.estado = 'VIGENTE' AND fc.diferencia <> 0

  UNION ALL
  SELECT 'COSTOS_INDIRECTOS', m.occurred_date, -abs(m.fee_amount),
         'mp_financial_movement', m.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('MP fee ' || m.movement_kind)::TEXT
    FROM mp_financial_movement m
   WHERE m.fee_amount <> 0

  UNION ALL
  SELECT 'OTROS_INGRESOS_FINANCIEROS', m.occurred_date, m.net_amount,
         'mp_financial_movement', m.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         'MP yield'::TEXT
    FROM mp_financial_movement m
   WHERE m.movement_kind = 'yield'

  UNION ALL
  SELECT CASE me.event_type WHEN 'RETIRO' THEN 'RETIROS' ELSE 'RESERVAS_INTERNAS' END,
         me.effective_date,
         CASE WHEN me.compensates_event_id IS NULL THEN -me.amount ELSE me.amount END,
         'management_event', me.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         me.reason
    FROM management_event me
   WHERE me.event_type::TEXT IN ('RETIRO', 'RESERVA_INTERNA')   -- [0152] an aporte de socio is never in the P&L

  UNION ALL
  -- [0101] a registered expense without a current purchase on its payment: SIN CLASIFICAR (once; the purchase replaces it)
  SELECT 'GASTOS_SIN_CLASIFICAR', ep.economic_date, -ep.amount,
         'expense_pending_classification', ep.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         (ep.concept || ' (sin clasificar)')::TEXT
    FROM expense_pending_classification ep
   WHERE NOT EXISTS (SELECT 1 FROM purchases pu WHERE pu.paid_operation_id = ep.payment_operation_id AND pu.is_current)

  UNION ALL
  -- [0126] the feed consumed in a closed month, at its recipe cost per kg (from feed_cost_start())
  SELECT 'COSTOS_DIRECTOS', (cc.period + INTERVAL '1 month - 1 day')::DATE, -cc.consumption_cost,
         'feed_consumption', (cc.feed_type_id::TEXT || ':' || cc.period::TEXT), NULL::UUID, 'OPERATING'::purchase_nature, NULL::UUID,
         ('Alimento consumido — ' || cc.feed_type_nombre)::TEXT
    FROM report_feed_consumption_cost cc
   WHERE cc.period >= feed_cost_start() AND cc.consumption_cost IS NOT NULL AND cc.consumption_cost <> 0

  UNION ALL
  -- [0143] the IVA included in what was invoiced to consumidor final (Factura B issued): the sales are recorded WITH IVA, so the
  -- invoiced part's IVA leaves the net sales (owner 2026-11-26). Only issued Facturas B; on the invoice date.
  SELECT 'VENTAS_NETAS', d.document_date, -sum(c.tax_amount),
         'fiscal_document', d.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('IVA de ventas facturadas (Factura B' || coalesce(' ' || d.external_number, '') || ')')::TEXT
    FROM fiscal_document d
    JOIN fiscal_document_component c ON c.fiscal_document_id = d.id AND c.tax_kind = 'IVA'
   WHERE d.direction = 'DEBITO' AND d.document_type = 'INVOICE_B'
   GROUP BY d.id, d.document_date, d.external_number

  UNION ALL
  -- [0146] a credit note of a Factura B gives back its IVA to the net sales, on the credit note's date (the inverse of the line above)
  SELECT 'VENTAS_NETAS', d.document_date, sum(c.tax_amount),
         'fiscal_document', d.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('IVA devuelto por nota de crédito' || coalesce(' ' || d.external_number, '') || ' (Factura B' || coalesce(' ' || o.external_number, '') || ')')::TEXT
    FROM fiscal_document d
    JOIN fiscal_document o ON o.id = d.cancels_document_id AND o.document_type = 'INVOICE_B'
    JOIN fiscal_document_component c ON c.fiscal_document_id = d.id AND c.tax_kind = 'IVA'
   WHERE d.direction = 'DEBITO' AND d.document_type = 'CREDIT_NOTE'
   GROUP BY d.id, d.document_date, d.external_number, o.external_number
) u
WHERE (SELECT current_app_role()) = 'ADMIN';


-- fin_operation_list (0152 body; [0153] marks the «Fecha pago» filter). A new signature: the old one is dropped.
DROP FUNCTION fin_operation_list(DATE, DATE, TEXT, UUID, BOOLEAN, TEXT, UUID, UUID, TEXT, UUID, TEXT, NUMERIC, TEXT, TEXT, INTEGER, INTEGER, UUID, BOOLEAN, TEXT);
CREATE FUNCTION fin_operation_list(
  p_from        DATE    DEFAULT NULL,
  p_to          DATE    DEFAULT NULL,
  p_tipo        TEXT    DEFAULT NULL,
  p_account_id  UUID    DEFAULT NULL,
  p_sin_cuenta  BOOLEAN DEFAULT false,
  p_estado      TEXT    DEFAULT NULL,
  p_group_id    UUID    DEFAULT NULL,
  p_category_id UUID    DEFAULT NULL,
  p_nature      TEXT    DEFAULT NULL,
  p_supplier_id UUID    DEFAULT NULL,
  p_search      TEXT    DEFAULT NULL,
  p_amount      NUMERIC DEFAULT NULL,
  p_order       TEXT    DEFAULT 'FECHA',
  p_focus       TEXT    DEFAULT NULL,
  p_limit       INTEGER DEFAULT 50,
  p_offset      INTEGER DEFAULT 0,
  p_tag_id      UUID    DEFAULT NULL,    -- [0127] only the rows of expenses with this tag
  p_sin_etiqueta BOOLEAN DEFAULT false,  -- [0127] only the rows of expenses WITHOUT a tag
  p_comprobante TEXT    DEFAULT NULL,    -- [0137] 'CON': rows of expenses with an invoice number or a file; 'SIN': rows of expenses with neither
  p_pay_from    DATE    DEFAULT NULL,    -- [0153] «Fecha pago» from: only rows paid / collected / done on or after it
  p_pay_to      DATE    DEFAULT NULL     -- [0153] «Fecha pago» to
) RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_search TEXT := nullif(btrim(p_search), '');
  v_like   TEXT;
  v_amount NUMERIC := abs(p_amount);
  v_focus  TEXT := nullif(btrim(p_focus), '');
  v_mp     UUID;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'INVALID_LIMIT: 1 to 100'; END IF;
  IF p_offset IS NULL OR p_offset < 0 THEN RAISE EXCEPTION 'INVALID_OFFSET'; END IF;
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN RAISE EXCEPTION 'INVALID_RANGE: from after to'; END IF;
  IF p_pay_from IS NOT NULL AND p_pay_to IS NOT NULL AND p_pay_from > p_pay_to THEN RAISE EXCEPTION 'INVALID_RANGE: from after to'; END IF;   -- [0153]
  IF p_tipo IS NOT NULL AND p_tipo NOT IN ('INGRESO', 'EGRESO', 'TRANSFERENCIA') THEN RAISE EXCEPTION 'INVALID_TIPO'; END IF;
  IF p_estado IS NOT NULL AND p_estado NOT IN ('PENDIENTE', 'COMPLETADA', 'POR_REVISAR') THEN RAISE EXCEPTION 'INVALID_ESTADO'; END IF;
  IF p_nature IS NOT NULL AND p_nature NOT IN ('OPERATING', 'REINVESTMENT', 'INVESTMENT') THEN RAISE EXCEPTION 'INVALID_NATURE'; END IF;
  IF coalesce(p_order, 'FECHA') NOT IN ('FECHA', 'CARGA') THEN RAISE EXCEPTION 'INVALID_ORDER'; END IF;
  IF p_comprobante IS NOT NULL AND p_comprobante NOT IN ('CON', 'SIN') THEN RAISE EXCEPTION 'INVALID_COMPROBANTE'; END IF;
  IF length(v_search) > 100 OR length(v_focus) > 120 THEN RAISE EXCEPTION 'INVALID_SEARCH: too long'; END IF;
  v_like := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  SELECT id INTO v_mp FROM financial_account WHERE nombre = 'Mercado Pago' AND account_type = 'EXTERNAL_SERVICE';

  RETURN (
  WITH cur AS MATERIALIZED (
    -- the current version of every purchase, by chain root (few rows: the chain is resolved once here)
    SELECT pu.id, purchase_chain_root(pu.id) AS root, pu.supplier_id, pu.expense_category_id, pu.nature::TEXT AS nature, pu.subcategory,
           pu.counterparty_name, pu.amount_total, pu.economic_date, pu.created_at, pu.supplier_invoice_number, pu.fiscal_document_id
      FROM purchases pu WHERE pu.is_current
  ), comp AS MATERIALIZED (
    -- [0137] the expenses (by root) with an invoice / receipt: the invoice number or a file (ERP upload or WhatsApp) of the version in
    -- force or of the original one — what the column «Factura / comprobante» shows
    SELECT c.root FROM cur c
     WHERE p_comprobante IS NOT NULL
       AND (nullif(btrim(c.supplier_invoice_number), '') IS NOT NULL
         OR EXISTS (SELECT 1 FROM purchases r WHERE r.id = c.root AND nullif(btrim(r.supplier_invoice_number), '') IS NOT NULL)
         OR EXISTS (SELECT 1 FROM purchase_attachment pa WHERE pa.purchase_id IN (c.id, c.root))
         OR EXISTS (SELECT 1 FROM document_link dl WHERE dl.target_kind = 'PURCHASE' AND dl.target_id IN (c.id::TEXT, c.root::TEXT)))
  ), lk AS MATERIALIZED (
    -- the expense / invoice an operation belongs to, from the recorded links only (first by link kind, then by root)
    SELECT DISTINCT ON (x.op) x.op, x.root FROM (
      SELECT c.paid_operation_id AS op, c.root, 1 AS prio FROM (SELECT p.paid_operation_id, cu.root FROM purchases p JOIN cur cu ON cu.id = p.id WHERE p.paid_operation_id IS NOT NULL) c
      UNION ALL SELECT ep.financial_operation_id, e.purchase_root_id, 2 FROM expense_payable_payment ep JOIN expense_payable e ON e.id = ep.payable_id
      UNION ALL SELECT a.financial_operation_id, a.purchase_root_id, 3 FROM purchase_payment_allocation a WHERE a.financial_operation_id IS NOT NULL
      UNION ALL SELECT ev.financial_operation_id, a.purchase_root_id, 4 FROM financial_instrument_event ev
                  JOIN purchase_payment_allocation a ON a.financial_instrument_id = ev.financial_instrument_id WHERE ev.financial_operation_id IS NOT NULL
      UNION ALL SELECT s.financial_operation_id, s.purchase_root_id, 5 FROM purchase_mp_settlement s WHERE s.financial_operation_id IS NOT NULL
    ) x ORDER BY x.op, x.prio, x.root
  ), ops AS MATERIALIZED (
    SELECT o.id, o.effective_date, o.created_at, o.operation_type::TEXT AS operation_type, o.external_ref, o.reason, o.source_entity_type,
           o.source_entity_id, c.kind, c.label, pa.total, pa.has_in, pa.has_out,
           CASE WHEN o.operation_type::TEXT = 'TRANSFER' OR (pa.has_in AND pa.has_out AND pa.total = 0) THEN 'TRANSFERENCIA'
                WHEN pa.total > 0 THEN 'INGRESO' ELSE 'EGRESO' END AS tipo,
           lk.root,
           CASE WHEN o.operation_type::TEXT = 'SUPPLIER_PAYMENT' THEN sp.id END AS payee,
           concat_ws(' ', sp.nombre, cl.nombre, pu.subcategory, pu.counterparty_name, ie.nm, al.nm) AS names
      FROM financial_operation o
     CROSS JOIN LATERAL fin_movement_class(o.operation_type::TEXT, o.external_ref) c
     CROSS JOIN LATERAL (SELECT sum(p.signed_amount) AS total, bool_or(p.signed_amount > 0) AS has_in, bool_or(p.signed_amount < 0) AS has_out
                           FROM financial_posting p WHERE p.financial_operation_id = o.id) pa
      LEFT JOIN lk ON lk.op = o.id
      LEFT JOIN suppliers sp ON o.operation_type::TEXT = 'SUPPLIER_PAYMENT' AND sp.id::TEXT = o.source_entity_id
      LEFT JOIN collections co ON o.source_entity_type = 'collections' AND co.id::TEXT = o.source_entity_id
      LEFT JOIN clients cl ON cl.id = co.cliente_id
      LEFT JOIN LATERAL (SELECT x.subcategory, x.counterparty_name FROM purchases x WHERE x.paid_operation_id = o.id AND x.is_current LIMIT 1) pu ON true
      LEFT JOIN LATERAL (SELECT string_agg(DISTINCT concat_ws(' ', i.cheque_number, s2.nombre, c2.nombre), ' ') AS nm FROM financial_instrument_event ev JOIN financial_instrument i ON i.id = ev.financial_instrument_id
                           LEFT JOIN suppliers s2 ON s2.id = i.supplier_id LEFT JOIN clients c2 ON c2.id = i.cliente_id WHERE ev.financial_operation_id = o.id) ie ON true
      LEFT JOIN LATERAL (SELECT string_agg(DISTINCT concat_ws(' ', s3.nombre, r.supplier_invoice_number), ' ') AS nm FROM purchase_payment_allocation x
                           JOIN purchases r ON r.id = x.purchase_root_id LEFT JOIN suppliers s3 ON s3.id = r.supplier_id WHERE x.financial_operation_id = o.id) al ON true
     WHERE pa.total IS NOT NULL
       -- [0132] a CLASSIFIED Mercado Pago outflow: its provisional («pendiente de clasificar») and its release («salida clasificada») are
       -- bookkeeping that nets to zero (ADR-021) — only the classified operation (and its tax) is a movement of the list
       AND NOT EXISTS (SELECT 1 FROM mp_pending_outflow mpo WHERE mpo.provisional_operation_id = o.id
                          AND EXISTS (SELECT 1 FROM mp_pending_outflow_resolution mpr WHERE mpr.pending_id = mpo.id))
       AND NOT EXISTS (SELECT 1 FROM mp_pending_outflow_resolution mpr WHERE mpr.reversal_operation_id = o.id)
       -- [0144] a payment date change is not a movement: the replaced payment and its reversal are not rows (the new payment is)
       AND NOT EXISTS (SELECT 1 FROM expense_payment_date_change dc WHERE dc.old_operation_id = o.id OR dc.reversal_operation_id = o.id)
  ), pend_exp AS MATERIALIZED (
    SELECT e.payable_id, e.purchase_root_id, e.economic_date, e.concept, e.counterparty_name, e.category_name, e.pending, e.amount, e.paid, e.due_date,
           e.planned_date, e.created_at, e.created_by
      FROM fin_expense_payables e WHERE e.pending > 0
  ), pend_inv AS MATERIALIZED (
    SELECT f.purchase_id, f.purchase_root_id, f.supplier_id, f.supplier_name, f.supplier_invoice_number, f.economic_date, f.amount_total, f.scheduled, f.debited,
           f.other_payments, f.amount_total - f.debited - f.other_payments AS unpaid, f.due_date, f.planned_date,
           (SELECT pu.created_at FROM purchases pu WHERE pu.id = f.purchase_root_id) AS created_at,
           (SELECT c.subcategory FROM cur c WHERE c.id = f.purchase_id) AS concept
      FROM fin_purchase_payment_status f WHERE f.amount_total - f.debited - f.other_payments > 0
  ), mp_pend AS MATERIALIZED (
    -- paid with Mercado Pago, its movement not linked yet (no settlement)
    SELECT l.purchase_root_id, l.mp_account_id, l.created_at, c.id AS purchase_id, c.economic_date, c.amount_total, c.subcategory, c.counterparty_name
      FROM purchase_mp_link l JOIN cur c ON c.root = l.purchase_root_id
     WHERE NOT EXISTS (SELECT 1 FROM purchase_mp_settlement s WHERE s.purchase_root_id = l.purchase_root_id)
       AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = l.purchase_root_id)   -- [0142] annulled: not waiting
  ), u AS (
    SELECT 'OP:' || o.id AS row_key, 'OP' AS row_kind, o.effective_date AS d, o.created_at AS ca, o.tipo,
           CASE WHEN o.tipo = 'INGRESO' THEN o.total ELSE -abs(CASE WHEN o.tipo = 'TRANSFERENCIA' THEN (SELECT sum(p.signed_amount) FILTER (WHERE p.signed_amount > 0) FROM financial_posting p WHERE p.financial_operation_id = o.id) ELSE o.total END) END AS amount,
           'COMPLETADA' AS estado, NULL::TEXT AS concepto, o.label AS detalle,
           (SELECT array_agg(DISTINCT p.financial_account_id) FROM financial_posting p WHERE p.financial_operation_id = o.id) AS accounts,
           o.id AS op_id, NULL::UUID AS ref_uuid, NULL::BIGINT AS ref_id,
           concat_ws(' ', o.names, o.label, o.reason, o.external_ref) AS hay,
           o.root, coalesce(c.supplier_id, o.payee) AS supplier_id,
           -- [0133] a partner withdrawal: its socio is its subcategory (group «Retiros de socios»)
           coalesce(c.expense_category_id, (SELECT me.socio_category_id FROM management_event me WHERE me.financial_operation_id = o.id LIMIT 1)) AS category_id,
           c.nature, false AS informativo
      FROM ops o LEFT JOIN cur c ON c.root = o.root
    UNION ALL
    SELECT 'GASTO:' || e.payable_id, 'GASTO', e.economic_date, e.created_at, 'EGRESO', -e.pending, 'PENDIENTE', coalesce(e.concept, e.counterparty_name, 'Gasto a pagar'),
           'Gasto pendiente de pago' || CASE WHEN e.paid > 0 THEN ' (resto)' ELSE '' END, NULL::UUID[], NULL::BIGINT, e.payable_id, NULL::BIGINT,
           concat_ws(' ', e.concept, e.counterparty_name, e.category_name),
           e.purchase_root_id, c.supplier_id, c.expense_category_id, c.nature, false
      FROM pend_exp e LEFT JOIN cur c ON c.root = e.purchase_root_id
    UNION ALL
    SELECT 'FACTURA:' || f.purchase_root_id, 'FACTURA', f.economic_date, f.created_at, 'EGRESO', -f.unpaid, 'PENDIENTE',
           coalesce(f.concept, f.supplier_name) || coalesce(' · Factura ' || f.supplier_invoice_number, ''),
           'Factura de proveedor pendiente' || CASE WHEN f.scheduled > 0 THEN ' · con cheques por debitar' ELSE '' END, NULL::UUID[], NULL::BIGINT, f.purchase_root_id, NULL::BIGINT,
           concat_ws(' ', f.supplier_name, f.supplier_invoice_number, f.concept),
           f.purchase_root_id, f.supplier_id, c.expense_category_id, c.nature, false
      FROM pend_inv f LEFT JOIN cur c ON c.root = f.purchase_root_id
    UNION ALL
    SELECT 'CHEQUE:' || i.id, 'CHEQUE', coalesce(i.maturity_date, i.issued_date), i.created_at, 'EGRESO', -i.amount, 'PENDIENTE',
           CASE i.instrument_type::TEXT WHEN 'ECHEQ' THEN 'eCheq ' ELSE 'Cheque ' END || coalesce(i.cheque_number, ''),
           'Cheque propio por debitar', ARRAY[i.bank_account_id], NULL::BIGINT, i.id, NULL::BIGINT,
           concat_ws(' ', i.cheque_number, s.nombre), NULL::UUID, i.supplier_id, NULL::UUID, NULL::TEXT, false
      FROM financial_instrument i LEFT JOIN suppliers s ON s.id = i.supplier_id
     WHERE i.direction::TEXT = 'ISSUED' AND i.estado::TEXT = 'ISSUED'
       AND NOT EXISTS (SELECT 1 FROM purchase_payment_allocation a WHERE a.financial_instrument_id = i.id)
    UNION ALL
    SELECT 'CHEQUE_RECIBIDO:' || i.id, 'CHEQUE_RECIBIDO', coalesce(i.maturity_date, i.received_date), i.created_at, 'INGRESO', i.amount, 'PENDIENTE',
           CASE i.instrument_type::TEXT WHEN 'ECHEQ' THEN 'eCheq ' ELSE 'Cheque ' END || coalesce(i.cheque_number, '') || coalesce(' · ' || cl.nombre, ''),
           CASE i.estado::TEXT WHEN 'DEPOSITED' THEN 'Cheque recibido depositado, por acreditar' ELSE 'Cheque recibido en cartera' END,
           CASE WHEN i.bank_account_id IS NOT NULL THEN ARRAY[i.bank_account_id] END, NULL::BIGINT, i.id, NULL::BIGINT,
           concat_ws(' ', i.cheque_number, cl.nombre), NULL::UUID, NULL::UUID, NULL::UUID, NULL::TEXT, false
      FROM financial_instrument i LEFT JOIN clients cl ON cl.id = i.cliente_id
     WHERE i.direction::TEXT = 'RECEIVED' AND i.estado::TEXT IN ('RECEIVED', 'DEPOSITED')
    UNION ALL
    SELECT 'TRANSFERENCIA:' || t.id, 'TRANSFERENCIA', t.effective_date, t.created_at, 'TRANSFERENCIA', -t.amount, 'PENDIENTE',
           fa.nombre || ' → ' || ta.nombre, 'Transferencia anticipada, esperando su movimiento', ARRAY[t.from_account_id, t.to_account_id], NULL::BIGINT, NULL::UUID, t.id,
           concat_ws(' ', fa.nombre, ta.nombre, t.reason), NULL::UUID, NULL::UUID, NULL::UUID, NULL::TEXT, false
      FROM fin_transfer_intent t JOIN financial_account fa ON fa.id = t.from_account_id JOIN financial_account ta ON ta.id = t.to_account_id
     WHERE t.status = 'PENDIENTE'
    UNION ALL
    SELECT 'MP_PENDIENTE:' || m.purchase_root_id, 'MP_PENDIENTE', m.economic_date, m.created_at, 'EGRESO', -m.amount_total, 'COMPLETADA',
           coalesce(m.subcategory, m.counterparty_name, 'Gasto pagado con Mercado Pago'), 'Pagado con Mercado Pago · falta vincular su movimiento',
           ARRAY[m.mp_account_id], NULL::BIGINT, m.purchase_root_id, NULL::BIGINT,
           concat_ws(' ', m.subcategory, m.counterparty_name), m.purchase_root_id, c.supplier_id, c.expense_category_id, c.nature, true
      FROM mp_pend m LEFT JOIN cur c ON c.root = m.purchase_root_id
  ), ud AS (
    -- [0144] backlog #8: the date of the row's expense (its current version); a row of no expense keeps its own date
    SELECT u.*, coalesce((SELECT c.economic_date FROM cur c WHERE c.root = u.root), u.d) AS fd FROM u
  ), fl AS MATERIALIZED (
    SELECT * FROM ud u
     WHERE (v_focus IS NOT NULL AND u.row_key = v_focus)
        OR (v_focus IS NULL
            AND (p_from IS NULL OR u.fd >= p_from) AND (p_to IS NULL OR u.fd <= p_to)   -- [0144] by the expense date
            -- [0153] by the payment date: the movement date of a row that is paid / collected / done
            AND (p_pay_from IS NULL OR (u.estado = 'COMPLETADA' AND u.d >= p_pay_from)) AND (p_pay_to IS NULL OR (u.estado = 'COMPLETADA' AND u.d <= p_pay_to))
            AND (p_tipo IS NULL OR u.tipo = p_tipo)
            -- [0127] expense tag: rows linked to an expense (root) with that tag / with none
            AND (p_tag_id IS NULL OR EXISTS (SELECT 1 FROM purchase_tag t WHERE t.purchase_root_id = u.root AND t.project_id = p_tag_id))
            AND (NOT coalesce(p_sin_etiqueta, false) OR (u.root IS NOT NULL AND NOT EXISTS (SELECT 1 FROM purchase_tag t WHERE t.purchase_root_id = u.root)))
            -- [0137] invoice / receipt: rows linked to an expense (root) with one / without one (rows of no expense are never «sin comprobante»)
            AND (p_comprobante IS NULL
              OR (p_comprobante = 'CON' AND EXISTS (SELECT 1 FROM comp k WHERE k.root = u.root))
              OR (p_comprobante = 'SIN' AND u.root IS NOT NULL AND NOT EXISTS (SELECT 1 FROM comp k WHERE k.root = u.root)))
            AND (p_estado IS NULL OR u.estado = p_estado
              -- Por revisar: what still needs a classification or its Mercado Pago movement (never money: a filter of the same rows)
              OR (p_estado = 'POR_REVISAR' AND (u.row_kind = 'MP_PENDIENTE'
                    OR EXISTS (SELECT 1 FROM ops o WHERE o.id = u.op_id AND o.kind = 'PENDIENTE_MP')
                    OR EXISTS (SELECT 1 FROM expense_pending_classification e WHERE e.payment_operation_id = u.op_id
                                 AND NOT EXISTS (SELECT 1 FROM purchases pu WHERE pu.paid_operation_id = e.payment_operation_id AND pu.is_current)))))
            AND (p_account_id IS NULL OR p_account_id = ANY (u.accounts))
            AND (NOT coalesce(p_sin_cuenta, false) OR u.accounts IS NULL)
            -- [0144] backlog #7: an invoice with several feed ingredients matches by any of them (feed_purchase_part)
            AND (p_category_id IS NULL OR u.category_id = p_category_id
                 OR EXISTS (SELECT 1 FROM feed_purchase_part fp WHERE fp.purchase_root_id = u.root AND fp.expense_category_id = p_category_id))
            AND (p_group_id IS NULL OR EXISTS (SELECT 1 FROM expense_category ec WHERE ec.id = u.category_id AND ec.group_id = p_group_id)
                 OR EXISTS (SELECT 1 FROM feed_purchase_part fp JOIN expense_category ec ON ec.id = fp.expense_category_id
                             WHERE fp.purchase_root_id = u.root AND ec.group_id = p_group_id))
            AND (p_nature IS NULL OR u.nature = p_nature)
            AND (p_supplier_id IS NULL OR u.supplier_id = p_supplier_id)
            AND ((v_search IS NULL AND v_amount IS NULL)
              OR (v_search IS NOT NULL AND (u.hay ILIKE v_like OR u.op_id::TEXT = v_search))
              OR (v_amount IS NOT NULL AND (abs(u.amount) = v_amount
                    OR (u.op_id IS NOT NULL AND EXISTS (SELECT 1 FROM financial_posting p WHERE p.financial_operation_id = u.op_id AND abs(p.signed_amount) = v_amount))))))
  ), page AS (
    SELECT * FROM fl
     ORDER BY CASE WHEN coalesce(p_order, 'FECHA') = 'CARGA' THEN fl.ca END DESC NULLS LAST, fl.fd DESC NULLS LAST, fl.ca DESC NULLS LAST, fl.row_key DESC   -- [0144] fd
     LIMIT p_limit OFFSET p_offset
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM fl),
    -- the money of the filtered rows, each amount once (an informative Mercado Pago row is already its provisional outflow)
    'importe', (SELECT coalesce(sum(fl.amount) FILTER (WHERE NOT fl.informativo), 0) FROM fl),
    'rows', coalesce((SELECT jsonb_agg(r.j ORDER BY r.n) FROM (
      SELECT row_number() OVER (ORDER BY CASE WHEN coalesce(p_order, 'FECHA') = 'CARGA' THEN pg.ca END DESC NULLS LAST, pg.fd DESC NULLS LAST, pg.ca DESC NULLS LAST, pg.row_key DESC) AS n,
             jsonb_build_object(
               'row_key', pg.row_key, 'row_kind', pg.row_kind, 'date', pg.d, 'expense_date', pg.fd, 'created_at', pg.ca, 'tipo', pg.tipo, 'amount', pg.amount, 'informativo', pg.informativo,   -- [0144] expense_date; [0145] restored tipo / amount / informativo
               'estado', pg.estado,
               'concepto', coalesce(pg.concepto, (SELECT coalesce(
                   -- [0139] the bank debit of an own cheque / eCheq paid for an expense: «eCheq 035 · <expense>» (backlog #6, owner 2026-11-25)
                   (SELECT CASE WHEN o2.operation_type::TEXT = 'INSTRUMENT_DEBIT'
                                THEN coalesce((SELECT CASE i.instrument_type::TEXT WHEN 'ECHEQ' THEN 'eCheq ' ELSE 'Cheque ' END || coalesce(i.cheque_number || ' · ', '')
                                                 FROM financial_instrument_event ev JOIN financial_instrument i ON i.id = ev.financial_instrument_id
                                                WHERE ev.financial_operation_id = o2.id LIMIT 1), '')
                                ELSE '' END || coalesce(c.subcategory, c.counterparty_name) FROM cur c WHERE c.root = pg.root),
                   (SELECT CASE i.instrument_type::TEXT WHEN 'ECHEQ' THEN 'eCheq ' ELSE 'Cheque ' END || coalesce(i.cheque_number, '') || ' · ' || coalesce(s.nombre, cl.nombre, '')
                      FROM financial_instrument_event ev JOIN financial_instrument i ON i.id = ev.financial_instrument_id
                      LEFT JOIN suppliers s ON s.id = i.supplier_id LEFT JOIN clients cl ON cl.id = i.cliente_id WHERE ev.financial_operation_id = o2.id LIMIT 1),
                   (SELECT 'Cobro · ' || cl.nombre FROM collections co JOIN clients cl ON cl.id = co.cliente_id
                     WHERE o2.source_entity_type = 'collections' AND co.id::TEXT = o2.source_entity_id),
                   (SELECT 'Pago a ' || s.nombre FROM suppliers s WHERE o2.operation_type::TEXT = 'SUPPLIER_PAYMENT' AND s.id::TEXT = o2.source_entity_id),
                   -- [0132] a Mercado Pago inflow says what it is (its movement kind and payment method; never the payer — 0097) and
                   -- its client when one is allocated
                   (SELECT CASE
                             WHEN m.movement_kind = 'yield' THEN 'Rendimiento MP'
                             WHEN coalesce(r.event_data->>'operation_type', '') IN ('money_transfer', 'account_fund')
                               OR coalesce(r.event_data->>'PAYMENT_METHOD_TYPE', r.event_data->>'payment_type_id', '') = 'bank_transfer' THEN 'Transferencia recibida MP'
                             WHEN coalesce(r.event_data->>'PAYMENT_METHOD_TYPE', r.event_data->>'payment_type_id', '') = 'credit_card' THEN 'Cobro con tarjeta MP'
                             ELSE 'Cobro MP' END
                           || coalesce(' · ' || (SELECT string_agg(DISTINCT cl.nombre, ', ') FROM mp_client_allocation a JOIN clients cl ON cl.id = a.cliente_id
                                                  WHERE a.mp_financial_movement_id = m.id AND a.reversal_of_id IS NULL
                                                    AND NOT EXISTS (SELECT 1 FROM mp_client_allocation b WHERE b.reversal_of_id = a.id)), '')
                      FROM mp_financial_movement m JOIN mp_source_record r ON r.id = m.mp_source_record_id
                     WHERE o2.operation_type::TEXT = 'MP_SETTLEMENT'
                       AND m.id = CASE WHEN o2.source_entity_type = 'mp_financial_movement' AND o2.source_entity_id ~ '^[0-9]{1,18}$' THEN o2.source_entity_id::BIGINT
                                       ELSE (SELECT rc.mp_financial_movement_id FROM mp_reconciliation rc WHERE rc.financial_operation_id = o2.id ORDER BY rc.id LIMIT 1) END),
                   -- [0132] short concepts: never the internal reference text (ids, ADR notes, statement line numbers)
                   CASE WHEN o2.external_ref LIKE 'MP-PENDING:%' AND o2.effective_date < corte_clasificacion_mp() THEN 'Salida MP sin detalle (antes del corte)'   -- [0140]
                        WHEN o2.external_ref LIKE 'MP-PENDING:%' THEN 'Salida MP sin clasificar'
                        WHEN o2.external_ref LIKE 'MP-OUTFLOW-TAX:%' OR o2.reason ILIKE 'Impuesto débitos y créditos%' OR tax_is_debcred_mp(o2.external_ref)
                          THEN 'Imp. débitos y créditos' || CASE WHEN o2.external_ref LIKE 'MP%' OR o2.reason ILIKE '%Mercado Pago%' THEN ' MP' ELSE '' END
                        WHEN o2.operation_type::TEXT IN ('OWNER_WITHDRAWAL', 'OWNER_CONTRIBUTION') THEN c2.label   -- [0152] aporte
                        WHEN o2.reason ~ '→' THEN initcap(left(btrim(substring(regexp_replace(o2.reason, '^(Owner|Meta [A-Z])[^:]*:\s*', '') FROM '^([^(,]+)')), 1))
                                                   || substr(btrim(substring(regexp_replace(o2.reason, '^(Owner|Meta [A-Z])[^:]*:\s*', '') FROM '^([^(,]+)')), 2)
                        WHEN o2.reason IS NOT NULL AND o2.reason !~* '^(ADR-?\d|phase\d)'
                          THEN nullif(btrim(regexp_replace(split_part(regexp_replace(o2.reason, '^(Owner|Meta [A-Z])[^:]*:\s*', ''), ' — ', 1), '\s*\([^)]*\)\s*$', '')), '') END,
                   c2.label)
                   FROM financial_operation o2 CROSS JOIN LATERAL fin_movement_class(o2.operation_type::TEXT, o2.external_ref) c2 WHERE o2.id = pg.op_id)),
               'detalle', pg.detalle, 'operation_id', pg.op_id, 'ref_uuid', pg.ref_uuid, 'ref_id', pg.ref_id,
               -- [0132] the Mercado Pago SOURCE_ID of an outflow still to classify (the cell classifies it; the concept no longer carries it)
               'mp_source_id', (SELECT mpo.source_id FROM mp_pending_outflow mpo WHERE mpo.provisional_operation_id = pg.op_id),
               -- [0133] a partner withdrawal (not a compensation): its socio can be set from the row
               'retiro', (SELECT jsonb_build_object('event_id', me.id, 'socio_id', me.socio_category_id) FROM management_event me
                           WHERE me.financial_operation_id = pg.op_id AND me.event_type::TEXT = 'RETIRO' AND me.compensates_event_id IS NULL LIMIT 1),
               -- [0152] an aporte de socio (not a compensation): its socio can be set from the row, it can be annulled
               'aporte', (SELECT jsonb_build_object('event_id', me.id, 'socio_id', me.socio_category_id) FROM management_event me
                           WHERE me.financial_operation_id = pg.op_id AND me.event_type::TEXT = 'APORTE' AND me.compensates_event_id IS NULL LIMIT 1),
               'purchase_root_id', pg.root, 'purchase_id', (SELECT c.id FROM cur c WHERE c.root = pg.root),
               'supplier_id', pg.supplier_id, 'supplier', (SELECT s.nombre FROM suppliers s WHERE s.id = pg.supplier_id),
               'category_id', pg.category_id, 'subcategory', (SELECT ec.nombre FROM expense_category ec WHERE ec.id = pg.category_id),
               'group_id', (SELECT ec.group_id FROM expense_category ec WHERE ec.id = pg.category_id),
               'category', (SELECT g.nombre FROM expense_category ec JOIN expense_category_group g ON g.id = ec.group_id WHERE ec.id = pg.category_id),
               'nature', pg.nature,
               'accounts', coalesce((SELECT jsonb_agg(jsonb_build_object('account_id', a.id, 'account_name', a.nombre, 'signed_amount',
                                  (SELECT sum(p.signed_amount) FROM financial_posting p WHERE p.financial_operation_id = pg.op_id AND p.financial_account_id = a.id))
                                  ORDER BY (SELECT sum(p.signed_amount) FROM financial_posting p WHERE p.financial_operation_id = pg.op_id AND p.financial_account_id = a.id) NULLS FIRST, a.nombre)
                                FROM financial_account a WHERE a.id = ANY (pg.accounts)), '[]'::jsonb),
               'conciliacion', CASE WHEN pg.op_id IS NULL THEN NULL ELSE (
                   SELECT CASE WHEN count(*) FILTER (WHERE q.needs) = 0 THEN CASE WHEN EXISTS (SELECT 1 FROM mp_reconciliation rr WHERE rr.financial_operation_id = pg.op_id) THEN 'MERCADO_PAGO' END
                               WHEN count(*) FILTER (WHERE q.needs AND q.matched) >= count(*) FILTER (WHERE q.needs) THEN 'CONCILIADA' ELSE 'SIN_CONCILIAR' END
                     FROM (SELECT (cut.anchor_date IS NOT NULL AND p.effective_date > cut.anchor_date) OR sm.id IS NOT NULL AS needs, sm.id IS NOT NULL AS matched
                             FROM financial_posting p
                             LEFT JOIN LATERAL (SELECT al.value_date AS anchor_date FROM fin_statement_cutover c JOIN fin_statement_line al ON al.id = c.cutoff_statement_line_id
                                                 WHERE c.financial_account_id = p.financial_account_id AND c.superseded_at IS NULL) cut ON true
                             LEFT JOIN fin_statement_match sm ON sm.financial_posting_id = p.id AND sm.reversed_at IS NULL
                            WHERE p.financial_operation_id = pg.op_id AND p.financial_account_id IS DISTINCT FROM v_mp) q) END,
               'clasificacion', CASE
                   WHEN pg.row_kind = 'MP_PENDIENTE' THEN 'MP_SIN_VINCULAR'
                   WHEN pg.op_id IS NULL THEN NULL
                   -- [0140] before the cutover (01/12/2026) a pending Mercado Pago outflow is closed without detail: nothing to review
                   WHEN pg.d >= corte_clasificacion_mp() AND (SELECT c.kind FROM financial_operation o CROSS JOIN LATERAL fin_movement_class(o.operation_type::TEXT, o.external_ref) c WHERE o.id = pg.op_id) = 'PENDIENTE_MP' THEN 'MP_SIN_CLASIFICAR'
                   WHEN EXISTS (SELECT 1 FROM expense_pending_classification e WHERE e.payment_operation_id = pg.op_id
                                 AND NOT EXISTS (SELECT 1 FROM purchases pu WHERE pu.paid_operation_id = e.payment_operation_id AND pu.is_current)) THEN 'GASTO_SIN_CLASIFICAR' END,
               'pending_class_id', CASE WHEN pg.op_id IS NOT NULL THEN (SELECT e.id FROM expense_pending_classification e WHERE e.payment_operation_id = pg.op_id
                                 AND NOT EXISTS (SELECT 1 FROM purchases pu WHERE pu.paid_operation_id = e.payment_operation_id AND pu.is_current) LIMIT 1) END,
               'pendiente', CASE pg.row_kind
                   WHEN 'GASTO' THEN (SELECT jsonb_build_object('total', e.amount, 'pagado', e.paid, 'pendiente', e.pending, 'vence', e.due_date, 'estimada', e.planned_date) FROM pend_exp e WHERE e.payable_id = pg.ref_uuid)
                   WHEN 'FACTURA' THEN (SELECT jsonb_build_object('purchase_id', f.purchase_id, 'total', f.amount_total, 'pagado', f.debited + f.other_payments, 'cheques_por_debitar', f.scheduled,
                                         'sin_cubrir', f.amount_total - f.debited - f.other_payments - f.scheduled, 'pendiente', f.unpaid, 'vence', f.due_date, 'estimada', f.planned_date)
                                          FROM pend_inv f WHERE f.purchase_root_id = pg.ref_uuid) END
             ) AS j
        FROM page pg) r), '[]'::jsonb))
  );
END $$;

ALTER  FUNCTION fin_operation_list(DATE, DATE, TEXT, UUID, BOOLEAN, TEXT, UUID, UUID, TEXT, UUID, TEXT, NUMERIC, TEXT, TEXT, INTEGER, INTEGER, UUID, BOOLEAN, TEXT, DATE, DATE) OWNER TO postgres;
REVOKE ALL     ON FUNCTION fin_operation_list(DATE, DATE, TEXT, UUID, BOOLEAN, TEXT, UUID, UUID, TEXT, UUID, TEXT, NUMERIC, TEXT, TEXT, INTEGER, INTEGER, UUID, BOOLEAN, TEXT, DATE, DATE) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION fin_operation_list(DATE, DATE, TEXT, UUID, BOOLEAN, TEXT, UUID, UUID, TEXT, UUID, TEXT, NUMERIC, TEXT, TEXT, INTEGER, INTEGER, UUID, BOOLEAN, TEXT, DATE, DATE) TO authenticated;
