# GuionVoz Studio

App 100 % estática (sin servidor): guiones y audios se guardan en el navegador (IndexedDB) y las claves de Google AI se introducen en la web.

## Desarrollo
```
npm install
npm run dev      # http://localhost:5173
npm test
```

## Publicar en Cloudflare Pages
- Build command: `npm run build` · Output directory: `dist`
- Node: `.node-version` ya fija 22.
- **No pongas la clave de Gemini en variables de Cloudflare** (acabaría en el código público): se añade en la web, botón «Claves de API».
- Desde terminal: `npx wrangler login` y luego `npm run deploy`.

## Datos
- Cada guion guarda sus propios audios (modo + velocidad) y la posición de reproducción.
- Datos por navegador/dispositivo; usa «Exportar» para copia JSON de los guiones.
