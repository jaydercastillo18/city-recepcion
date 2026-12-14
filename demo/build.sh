#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
stage=$(mktemp -d "$PWD"/.city-XXXXXX)
trap 'rm -r "$stage"' EXIT
mkdir -p "$stage/src/app"
cp package.json package-lock.json tsconfig.json "$stage/"
cp -r src/{components,lib,features,hooks,types} "$stage/src/"
cp src/app/{globals.css,layout.tsx} demo/page.tsx "$stage/src/app/"
cp demo/store.ts "$stage/src/"
cd "$stage"
echo "export default {output:'export',turbopack:{root:process.cwd()+'/..',rules:{'*.css':{loaders:['@tailwindcss/turbopack'],as:'*.css'}}}}" >next.config.mjs
sed -i "/import { Inter }/d; /const inter =/,/^});/d; s/ className={inter.variable}//; /maximumScale/d; /const instant/d" src/app/layout.tsx
sed -i '/url(.*city-ofertas/d' src/app/globals.css
sed -i 's|@/features/reception/actions|@/store|g;s|@/features/shipments/actions|@/store|g;s|\.\./admin-actions|@/store|g;s|/recepcion/\${shipment.id}|#${shipment.id}|g;s|"/recepcion"|"#envios"|g' src/features/{shipments,reception}/components/*.tsx src/features/reception/hooks/*.ts
sed -i '51,65c\      const blob = await (await import("@/store")).report(shipmentId,type==="pdf"); const filename=shipmentNumber+"."+(type==="pdf"?"pdf":"csv"); const url=URL.createObjectURL(blob);' src/features/reception/components/shipment-report-buttons.tsx
sed -i 's/Excel/CSV/g' src/features/reception/components/shipment-report-buttons.tsx
sed -i "s|<Link|<a|g;s|</Link>|</a>|g;/import Link from .next\/link/d" src/features/{shipments,reception}/components/*.tsx
cp ../demo/icon.svg src/app/
../node_modules/.bin/next build
cp ../demo/_headers out/
mkdir -p ../out
cp -r out/. ../out/
