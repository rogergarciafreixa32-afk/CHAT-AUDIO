import { X } from 'lucide-react';

interface GuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenApiKeys: () => void;
}

export function GuideModal({ isOpen, onClose, onOpenApiKeys }: GuideModalProps) {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="guide-modal-title"
    >
      <div className="w-full max-w-2xl max-h-[85vh] bg-white border border-slate-200 rounded-xl shadow-xl flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
          <div>
            <h2
              id="guide-modal-title"
              className="text-lg font-semibold text-slate-900"
            >
              Guardado, claves de API y despliegue
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Cómo se guarda tu trabajo y cómo publicar la web en Cloudflare
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar guía"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-6 text-sm text-slate-700 leading-relaxed">
          <section className="space-y-2">
            <h3 className="text-base font-semibold text-slate-900">
              1. Guardado automático de guiones y audios
            </h3>
            <ul className="list-disc pl-5 space-y-1 text-slate-600">
              <li>
                <strong>Cada guion guarda sus propios audios.</strong> Puedes cambiar de guion cuando quieras: al volver encontrarás los audios de cada modo y velocidad tal como los dejaste.
              </li>
              <li>
                Todo se guarda en el propio navegador (IndexedDB), también la posición exacta de reproducción. Si cierras la pestaña o la app, al volver retomas donde estabas.
              </li>
              <li>
                Los datos son <strong>por navegador y dispositivo</strong>. Si borras los datos del sitio, o abres la web en otro dispositivo, no estarán. Usa <strong>Exportar</strong> (barra lateral) para guardar una copia JSON de tus guiones; los audios se descargan en WAV desde el reproductor.
              </li>
              <li>
                Si cambias el texto de un guion después de generar un audio, verás un aviso para regenerarlo.
              </li>
            </ul>
          </section>

          <section className="space-y-2">
            <h3 className="text-base font-semibold text-slate-900">
              2. Claves de API de Google AI (Gemini)
            </h3>
            <p>
              La generación usa <code className="font-mono text-xs">gemini-3.8-flash-lite-tts</code> y, como alternativa, Gemini Live; el análisis con IA y la narrativa reducida usan <code className="font-mono text-xs">gemini-4-hydrogen</code>.
            </p>
            <ul className="list-disc pl-5 space-y-1 text-slate-600">
              <li>
                Añade tantas claves como quieras en <strong>Claves de API</strong> (barra superior). Se guardan solo en este navegador.
              </li>
              <li>
                <strong>Si una clave llega a su límite, se usa la siguiente automáticamente</strong> y esa pasa a ser la activa. Cuando todas se agotan, el modo Automático cambia al audio del navegador.
              </li>
              <li>
                Cada frase sintetizada se guarda en caché dentro de su guion: cambiar de velocidad o de modo no vuelve a gastar cuota.
              </li>
            </ul>
            <button
              type="button"
              onClick={onOpenApiKeys}
              className="mt-1 px-3.5 py-2 text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-lg hover:bg-indigo-100"
            >
              Gestionar claves de API
            </button>
          </section>

          <section className="space-y-2">
            <h3 className="text-base font-semibold text-slate-900">
              3. Publicar en Cloudflare Pages
            </h3>
            <p>
              La app es 100&nbsp;% estática (no necesita servidor). Ajustes en Cloudflare Pages:
            </p>
            <ol className="list-decimal pl-5 space-y-1.5 text-slate-600">
              <li>
                Sube el proyecto a GitHub y en Cloudflare crea un proyecto de <strong>Pages</strong> conectado al repositorio.
              </li>
              <li>
                <strong>Build command:</strong> <code className="font-mono text-xs">npm run build</code> · <strong>Output directory:</strong> <code className="font-mono text-xs">dist</code>.
              </li>
              <li>
                Variable de entorno <code className="font-mono text-xs">NODE_VERSION</code> = <code className="font-mono text-xs">22</code> (ya viene fijada en <code className="font-mono text-xs">.node-version</code>).
              </li>
              <li>
                <strong>No pongas ninguna clave de Gemini en las variables de Cloudflare:</strong> acabaría dentro del código público. Las claves se introducen en la propia web.
              </li>
              <li>
                También puedes publicar desde la terminal con <code className="font-mono text-xs">npm run deploy</code>.
              </li>
            </ol>
          </section>
        </div>

        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700"
          >
            Entendido
          </button>
        </div>
      </div>
    </div>
  );
}
