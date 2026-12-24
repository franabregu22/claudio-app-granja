import { useState, useEffect } from 'react';
import './index.css';
import { useAuth } from './auth/useAuth';
import { LoginScreen } from './auth/LoginScreen';
import { PedidosApp } from './features/pedidos/PedidosApp';
import { CobrosApp } from './features/cobros/CobrosApp';
import { CajaApp } from './features/caja/CajaApp';
import { guardarEstado } from './features/caja/useEstadoGuardado';
import { FinanzasApp } from './features/finanzas/FinanzasApp';
import { AdminApp } from './features/admin/AdminApp';
import { ProductionApp } from './features/production/ProductionApp';
import { DashboardApp } from './features/dashboard/DashboardApp';
import { ClasificacionApp } from './features/production/ClasificacionApp';
import { AlimentoApp } from './features/production/AlimentoApp';
import { CartonesApp } from './features/cartones/CartonesApp';
import { FeriaApp } from './features/feria/FeriaApp';
import { FiscalApp } from './features/fiscal/FiscalApp';
import { SueldosApp } from './features/sueldos/SueldosApp';
import { SociosApp } from './features/socios/SociosApp';
import { ChevronsLeft, ChevronsRight, LogOut, ShoppingCart, DollarSign, Wallet, BarChart3, Settings, Menu, X, Table, TrendingUp, CreditCard, Egg, Wheat, Store, Landmark, Users, HandCoins, Package } from 'lucide-react';
import { MercadoPagoApp } from './features/mercadopago/MercadoPagoApp';
import { modulesFor, resolveModule, ROLE_LABEL, type ModuleId } from './target/roles';

type Tab = ModuleId;

/** Owner 2026-12-15: the app reopens on the last tab used (this device). resolveModule still checks it against the role. */
const CLAVE_SOLAPA = 'granja.ultimaSolapa';
function leerSolapa(): Tab {
  try { return (localStorage.getItem(CLAVE_SOLAPA) as Tab | null) ?? 'pedidos'; } catch { return 'pedidos'; }
}

function App() {
  const { user, rol, loading, signOut } = useAuth();
  const [tab, setTab] = useState<Tab>(leerSolapa);

  useEffect(() => {
    try { localStorage.setItem(CLAVE_SOLAPA, tab); } catch { /* storage unavailable: starts on Pedidos */ }
  }, [tab]);
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768);
  const [sidebarOpen, setSidebarOpen] = useState(window.innerWidth >= 768);
  // owner 2026-12-24: on a computer the menu shrinks to its icons once a section is chosen (more room for the tables); a button opens it again
  const [compacto, setCompacto] = useState(false);
  const chico = compacto && !isMobile;

  useEffect(() => {
    const handleResize = () => {
      const mobile = window.innerWidth < 768;
      setIsMobile(mobile);
      if (mobile) setSidebarOpen(false);
      else setSidebarOpen(true);
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Disable scroll and arrow keys from changing number input values
  useEffect(() => {
    const handleNumberInputChange = (e: Event) => {
      const target = e.target as HTMLInputElement;
      if (target.type === 'number') {
        if (e instanceof WheelEvent || (e instanceof KeyboardEvent && ['ArrowUp', 'ArrowDown'].includes(e.key))) {
          e.preventDefault();
        }
      }
    };

    document.addEventListener('wheel', handleNumberInputChange, { passive: false });
    document.addEventListener('keydown', handleNumberInputChange, { passive: false });

    return () => {
      document.removeEventListener('wheel', handleNumberInputChange);
      document.removeEventListener('keydown', handleNumberInputChange);
    };
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen bg-stone-100 flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-[#A8552E]"></div>
      </div>
    );
  }

  if (!user) {
    return <LoginScreen />;
  }

  const MODULE_META: Record<ModuleId, { label: string; icon: typeof BarChart3 }> = {
    dashboard_produccion: { label: 'Dashboard', icon: BarChart3 },
    produccion: { label: 'Producción', icon: Table },
    clasificacion: { label: 'Clasificación', icon: Egg },
    alimento: { label: 'Alimento', icon: Wheat },
    cartones: { label: 'Cartones', icon: Package },
    pedidos: { label: 'Pedidos', icon: ShoppingCart },
    cobros: { label: 'Cuentas corrientes', icon: DollarSign },
    caja: { label: 'Caja', icon: Wallet },
    feria: { label: 'Feria', icon: Store },
    fiscal: { label: 'Fiscal', icon: Landmark },
    mercadopago: { label: 'Mercado Pago', icon: CreditCard },
    finanzas: { label: 'Finanzas', icon: TrendingUp },
    socios: { label: 'Socios', icon: HandCoins },
    sueldos: { label: 'Sueldos', icon: Users },
    admin: { label: 'Admin', icon: Settings },
  };
  // UX only: RLS and the in-body RPC checks remain the authorization authority.
  const modules = modulesFor(rol).map((id) => ({ id, ...MODULE_META[id] }));

  if (modules.length === 0) {
    return (
      <div className="min-h-screen bg-stone-100 flex items-center justify-center p-4">
        <div className="max-w-sm bg-[#FAF6EE] rounded-2xl shadow-lg p-8 text-center space-y-4">
          <p className="text-lg font-bold text-[#2C2419]">Sin acceso a la aplicación</p>
          <p className="text-sm text-[#4A4338]">Tu usuario no tiene un perfil activo habilitado. Consultá con el administrador.</p>
          <button onClick={signOut} className="px-4 py-2 bg-[#A8552E] text-white rounded-lg">Cerrar sesión</button>
        </div>
      </div>
    );
  }

  // Access control of the rendered module: a module outside the role's set is never mounted (falls back to the
  // role's first module). UX layer; RLS and the in-body RPC checks remain the authority.
  const currentTab = resolveModule(rol, tab) ?? modules[0].id;

  return (
    <div className="min-h-screen bg-stone-100 flex">
      {/* Sidebar — shrink-0: its width never yields to a wide screen in the content (e.g. the Caja tab bar) */}
      <div
        className={`bg-[#2C2419] text-white flex flex-col shrink-0 transition-all duration-300 ease-in-out overflow-hidden ${
          sidebarOpen ? (chico ? 'w-16' : 'w-64') : 'w-0'
        } ${isMobile ? 'fixed h-full z-40' : 'relative'}`}
      >
        {/* Logo */}
        {chico ? (
          <div className="py-4 border-b border-[#4A4338] flex justify-center">
            <button type="button" onClick={() => setCompacto(false)} title="Mostrar el menú completo" aria-label="Mostrar el menú completo"
              className="p-2 rounded text-[#D4AF37] hover:bg-[#3A3430]"><ChevronsRight className="w-5 h-5" /></button>
          </div>
        ) : (
          <div className="p-6 border-b border-[#4A4338] flex items-start justify-between gap-2">
            <div>
              <p className="text-xs font-semibold tracking-wide text-[#D4AF37] uppercase mb-1">
                Granja Santo Tomás
              </p>
              <p className="text-lg font-bold">Gestión</p>
            </div>
            {!isMobile && (
              <button type="button" onClick={() => setCompacto(true)} title="Achicar el menú" aria-label="Achicar el menú"
                className="p-1 rounded text-[#B8A89F] hover:text-white hover:bg-[#3A3430]"><ChevronsLeft className="w-5 h-5" /></button>
            )}
          </div>
        )}

        {/* Menu */}
        <nav className="flex-1 overflow-y-auto py-4">
          {modules.map((mod) => {
            const Icon = mod.icon;
            return (
              <button
                key={mod.id}
                onClick={() => {
                  setTab(mod.id);
                  if (isMobile) setSidebarOpen(false);
                  else setCompacto(true);
                }}
                title={chico ? mod.label : undefined}
                aria-label={mod.label}
                className={`w-full flex items-center gap-3 ${chico ? 'justify-center px-0' : 'px-4'} py-3 transition-colors ${
                  currentTab === mod.id
                    ? 'bg-[#A8552E] text-white border-r-4 border-[#D4AF37]'
                    : 'text-[#B8A89F] hover:text-white hover:bg-[#3A3430]'
                }`}
              >
                <Icon className="w-5 h-5" />
                {!chico && <span className="text-sm font-medium">{mod.label}</span>}
              </button>
            );
          })}
        </nav>

        {/* User Info & Logout */}
        <div className={`border-t border-[#4A4338] ${chico ? 'p-2' : 'p-4'} space-y-3`}>
          {!chico && <div className="text-xs">
            <p className="text-[#D4AF37] font-semibold mb-1">{user.email}</p>
            <span className="inline-block text-[10px] bg-[#A8552E] text-white px-2 py-1 rounded">
              {rol ? ROLE_LABEL[rol] : ''}
            </span>
          </div>}
          <button
            onClick={signOut}
            title={chico ? 'Cerrar sesión' : undefined}
            className="w-full flex items-center justify-center gap-2 text-sm text-[#B8A89F] hover:text-white hover:bg-[#3A3430] px-3 py-2 rounded transition-colors"
          >
            <LogOut className="w-4 h-4" />
            {!chico && 'Cerrar sesión'}
          </button>
        </div>
      </div>

      {/* Mobile overlay */}
      {isMobile && sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/10 z-30"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Main Content — min-w-0: it takes the remaining width; wide screens handle their own horizontal overflow */}
      <div className={`flex-1 min-w-0 min-h-screen flex flex-col ${isMobile && sidebarOpen ? 'z-20 relative pointer-events-none' : ''}`}>
        {/* Mobile header with toggle */}
        <div className="md:hidden bg-white border-b border-gray-200 px-4 py-3 flex items-center gap-3">
          <button
            onClick={() => setSidebarOpen(!sidebarOpen)}
            className="text-[#2C2419] hover:bg-gray-100 p-2 rounded"
          >
            {sidebarOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <p className="text-sm font-semibold text-[#2C2419]">Granja Santo Tomás</p>
        </div>

        {/* Content */}
        <div className="flex-1">
          {currentTab === 'produccion' && <ProductionApp />}
          {currentTab === 'dashboard_produccion' && <DashboardApp />}
          {currentTab === 'clasificacion' && <ClasificacionApp />}
          {currentTab === 'alimento' && <AlimentoApp />}
          {currentTab === 'cartones' && <CartonesApp />}
          {currentTab === 'pedidos' && <PedidosApp />}
          {currentTab === 'cobros' && <CobrosApp />}
          {currentTab === 'caja' && <CajaApp />}
          {currentTab === 'feria' && <FeriaApp />}
          {currentTab === 'fiscal' && <FiscalApp />}
          {currentTab === 'mercadopago' && <MercadoPagoApp />}
          {currentTab === 'finanzas' && <FinanzasApp onIrAClasificar={() => { guardarEstado('caja.porResolver', 'MP_CLASIFICAR'); setTab('caja'); }} onIrASocios={() => setTab('socios')} />}
          {currentTab === 'socios' && <SociosApp />}
          {currentTab === 'sueldos' && <SueldosApp />}
          {currentTab === 'admin' && <AdminApp />}
        </div>
      </div>
    </div>
  );
}

export default App;
