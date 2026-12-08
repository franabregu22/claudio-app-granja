# Feria V2 — carga, encargada, merma, promos y cierre por stock (owner 2026-12-08)

Aprobado por el owner en la conversación del 2026-12-08 («sí, aprobado, 3 % está bien. arrancá»). Reemplaza el flujo de cierre resumido (ADR-016) para las ferias nuevas; los cierres resumidos y las sesiones detalladas anteriores quedan como historial de solo lectura.

## Por qué
El cierre resumido compara el efectivo contado contra las ventas en efectivo **que declara la misma persona que vende**: no controla. El owner quiere (1) un cierre de caja lo más exacto posible, con una encargada vendiendo, y (2) saber cuánto se vende de cada presentación y su precio promedio real en la feria.

## Regla de control
- Maples vendidos al público (por presentación) = cargado − devuelto − merma − vendido a clientes registrados.
- Plata esperada del público = Σ vendidos × precio de feria − descuento de promos.
- Plata real del público = (efectivo contado − fondo inicial + gastos pagados con la caja − efectivo cobrado a clientes) + MP de la feria.
- Diferencia = plata real − plata esperada (negativo = faltante, positivo = sobrante).
- MP de la feria = entradas a MP del día de la feria (cobros y transferencias recibidas; una devolución resta; sin las transferencias de cuentas propias ni los aportes de socio; sin lo ya asignado a un cliente) − cobros por MP **registrados con fecha de ese día** (cobros declarados), excluido el propio cobro de MP que escribe el cierre de la feria.

Lo único que declara la encargada a mano: merma, promos, gastos, ventas a clientes y novedades.

## Flujo
1. **Día anterior (admin), Pedidos → «Nueva feria»:** fecha (por defecto mañana), lugar, maples por presentación (productos vendibles), precio de feria por presentación (precargado: último precio de feria del producto, si no lista Minorista; editable), promos predefinidas opcionales («2 chicos por 10.000»: componentes + precio). Se abre «Feria d/m». Se puede editar la carga (agregar más maples, cambiar precios) mientras está abierta.
2. **Durante la feria (perfil «Encargado feria», rol FERIA; solo ve Feria → vista encargada):**
   - ventas a clientes registrados: cliente, presentación, cantidad, precio precargado (último precio que pagó ese cliente por ese producto; si no, lista Mayorista; si no, precio de feria) — si lo cambia queda marcado; pago: efectivo / Mercado Pago / no pagó (cuenta corriente). Solo se cargan las ventas fiadas o con otro precio; quien paga precio de feria en el momento es público y no se carga.
   - merma: presentación, cantidad, motivo.
   - promos: usar una predefinida (cuántas veces) o armar una en el momento (queda marcada «armada en la feria», con hora y quién).
   - gastos: categoría (como cualquier gasto), concepto, importe. Sin foto.
   - novedades: texto libre con hora.
   - puede anular lo que cargó (queda registrado como anulado, no se borra). No ve esperado, diferencias ni el cierre.
3. **Cierre al día siguiente (admin):** devueltos por presentación, efectivo contado, fondo inicial, caja destino (por defecto Caja Chica). Vista previa calculada por la base; el admin puede anular cargas de la encargada y cambiar la categoría de un gasto antes de cerrar. Al cerrar:
   - venta al público: un pedido CONSUMIDOR FINAL de la feria con una línea por presentación (precio de feria) y, por cada promo, las líneas de sus componentes al precio de la promo repartido según el valor de lista (centavos redondeados por línea); entregado en la fecha de la feria;
   - ventas a clientes: un pedido por venta, etiquetado con la feria, entregado en la fecha de la feria; efectivo → cobro en la caja destino; MP → cobro declarado con fecha de la feria; no pagó → queda en su cuenta corriente;
   - parte de MP del público: cobro declarado de CONSUMIDOR FINAL (no mueve dinero: la plata ya entró por la importación de MP);
   - efectivo del público: cobro en efectivo en la caja destino (lo esperado menos MP, nunca negativo);
   - cada gasto: gasto sin proveedor pagado en efectivo desde la caja destino, con su categoría, en la fecha de la feria (aparece en Caja → Todas las operaciones y en el resultado por su categoría);
   - diferencia: ajuste en la caja destino (la caja termina con lo contado) y línea «Diferencia de caja» del resultado.
4. **Reabrir (admin, con motivo, período abierto):** deshace todos los efectos del cierre (pedidos, cobros, cobros declarados, gastos, ajuste) con movimientos compensatorios y la feria vuelve a abierta; el cierre anulado queda como historial.
5. **Reportes (admin):** por feria y por mes — maples cargados, merma (y % por presentación, **rojo si supera 3 %**), vendidos al público, vendidos a clientes, total vendido, importe, precio promedio real por presentación, diferencia de caja. Pedidos y el dashboard de ventas consolidan todo (pedidos comunes + ventas a clientes de la feria + venta al público), con filtro Todo / Solo pedidos / Solo feria.

## Decisiones técnicas (de Claude)
- Lo que carga la encargada es una **declaración** hasta el cierre: las ventas a clientes se vuelven pedidos y los gastos se vuelven gastos recién al cerrar. Así el admin corrige antes de que haya efectos contables.
- Se reutiliza `sales_session` (marcada `feria_v2`) para que los pedidos queden vinculados por `sales_session_id` (el reporte de ventas ya los muestra como canal FERIA). Tablas nuevas para carga, merma, promos, usos, gastos, ventas a clientes, novedades y cierre.
- El rol nuevo `FERIA` (valor nuevo de `rol_type`) solo ejecuta RPC de feria; lee todo por una RPC de vista (sin abrir RLS de otras tablas). El alta de la encargada: el owner crea el usuario en Supabase Auth y lo da de alta desde Feria → Encargadas (RPC ADMIN que crea su perfil FERIA).
- Los números del cierre los calcula la base (vista previa y cierre usan la misma función); React no calcula.
- El cierre guarda una foto de sus números (entradas MP del día, descontado, esperado, real, diferencia) porque las entradas de MP pueden cambiar después.

## Además en este release
- Caja → Todas las operaciones: filtro por **Fecha pago** (desde / hasta) en la columna Fecha pago (owner 2026-12-08, pendiente del backlog). Solo filas pagadas / cobradas / realizadas cuya fecha de movimiento cae en el rango.

## Fuera de alcance
- Stock de la granja (no existe stock de producto terminado); huevos sueltos (se cargan como el producto «Docena» si aplica).
- Modo sin conexión.
