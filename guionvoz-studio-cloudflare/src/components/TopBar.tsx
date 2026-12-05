import { KeyRound, Menu, Plus } from 'lucide-react';

export type WorkspaceSection = 'script' | 'studio';

interface TopBarProps {
  activeSection: WorkspaceSection;
  onSelectSection: (section: WorkspaceSection) => void;
  onOpenImport: () => void;
  onOpenGuide: () => void;
  onOpenApiKeys: () => void;
  hasApiKey: boolean;
  onToggleSidebar: () => void;
}

export function TopBar({
  activeSection,
  onSelectSection,
  onOpenImport,
  onOpenGuide,
  onOpenApiKeys,
  hasApiKey,
  onToggleSidebar,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-8">
      {/* Zone 1: Single-line Brand wordmark (+ mobile library drawer trigger) */}
      <div className="flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label="Abrir biblioteca de guiones"
          className="lg:hidden min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors"
        >
          <Menu className="w-5 h-5" />
        </button>
        <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          GuionVoz Studio
        </span>
      </div>

      {/* Zone 2: Clean single-line navigation links */}
      <nav
        aria-label="Navegación principal"
        className="hidden md:flex items-center gap-7 text-sm font-medium"
      >
        <button
          type="button"
          onClick={() => onSelectSection('script')}
          className={`py-1 whitespace-nowrap shrink-0 border-b-2 transition-colors ${
            activeSection === 'script'
              ? 'border-indigo-600 text-slate-900'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          Guion y participantes
        </button>
        <button
          type="button"
          onClick={() => onSelectSection('studio')}
          className={`py-1 whitespace-nowrap shrink-0 border-b-2 transition-colors ${
            activeSection === 'studio'
              ? 'border-indigo-600 text-slate-900'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          Audio y memorización
        </button>
        <button
          type="button"
          onClick={onOpenGuide}
          className="py-1 whitespace-nowrap shrink-0 border-b-2 border-transparent text-slate-600 hover:text-slate-900 transition-colors"
        >
          Ayuda y despliegue
        </button>
      </nav>

      {/* Zone 3: Single primary CTA */}
      <div className="shrink-0 flex items-center gap-2">
        <button
          type="button"
          onClick={onOpenApiKeys}
          aria-label="Claves de API de Google AI"
          title="Claves de API de Google AI"
          className={`relative inline-flex items-center gap-2 px-3 py-2 min-h-[40px] rounded-lg border text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
            hasApiKey
              ? 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              : 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
          }`}
        >
          <KeyRound className="w-4 h-4 shrink-0" />
          <span className="hidden sm:inline">Claves de API</span>
          {!hasApiKey && (
            <span
              aria-hidden="true"
              className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-500 ring-2 ring-white"
            />
          )}
        </button>
        <button
          type="button"
          onClick={onOpenImport}
          className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 active:scale-[0.99] transition-all whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4 shrink-0" />
          <span>Importar guion</span>
        </button>
      </div>
    </header>
  );
}
