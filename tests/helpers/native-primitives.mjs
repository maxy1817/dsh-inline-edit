import {build} from 'esbuild';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';

// Exercise the installed host's public primitives in jsdom; production resolves
// the browser module. The source modules are published package code; CSS is
// emitted in memory, never into the repository.
export async function buildNativePrimitives() {
  const root=fileURLToPath(new URL('../../node_modules/@deepseek-ai/dsh-client-ui-primitives/',import.meta.url));
  return build({
    stdin: {contents: `
      export {ImageLightbox} from './src/client/ImageLightbox.tsx';
      export {IconRefreshOutlineRegular} from './src/client/icons/index.tsx';
      export {ReferenceChip} from './src/client/user-text.tsx';
      export {ShortcutKeys} from './src/client/ShortcutKeys.tsx';
      export {pointerModality} from './src/client/input-modality.ts';
      export {useDismissOnOutsidePointer} from './src/client/useDismissOnOutsidePointer.ts';`, resolveDir:root, loader:'js'},
    bundle:true, write:false, outfile:'native-primitives.cjs', format:'cjs', platform:'browser',
    jsx:'automatic',
    loader:{'.css':'local-css'}, logLevel:'silent',
    plugins:[{name:'host-dependencies',setup(builder){
      builder.onResolve({filter:/^[^./\\]/},args=>({path:args.path,external:true,sideEffects:false}));
    }}],
  });
}

export async function loadNativeTooltip(require) {
  const result=await buildNativePrimitives();
  const module={exports:{}};
  vm.runInThisContext(`(function(require,module,exports){${result.outputFiles.find(file=>file.path.endsWith('.cjs')).text}\n})`)(require,module,module.exports);
  return module.exports;
}
