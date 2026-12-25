import { FilePlus2, FolderOpen, Redo2, Save, Undo2, Upload } from 'lucide-react'
import { newProject, openProject, redo, saveProject, undo, useEditor } from '../store/editor'
import { engine } from '../lib/engine'

export const projectName = (path: string | null) => path?.split(/[\\/]/).pop()?.replace(/\.vedit$/i, '') ?? 'Yeni proje'

export default function TitleBar() {
  const { path, dirty, past, future } = useEditor()
  const hasClips = useEditor((s) => s.tl.clips.length > 0)
  return (
    <header className="drag relative flex h-12 shrink-0 items-center pl-3 pr-[150px]">
      <div className="no-drag flex items-center gap-0.5">
        <button className="icon-btn tip-down tip-right" data-tip="Yeni proje" data-key="Ctrl N" aria-label="Yeni proje" onClick={newProject}><FilePlus2 size={17} /></button>
        <button className="icon-btn tip-down" data-tip="Proje aç" data-key="Ctrl O" aria-label="Proje aç" onClick={openProject}><FolderOpen size={17} /></button>
        <button className="icon-btn tip-down" data-tip="Kaydet" data-key="Ctrl S" aria-label="Kaydet" onClick={() => saveProject()}><Save size={17} /></button>
        <span className="mx-2 h-4 w-px bg-line" />
        <button className="icon-btn tip-down" data-tip="Geri al" data-key="Ctrl Z" aria-label="Geri al" disabled={!past.length} onClick={undo}><Undo2 size={17} /></button>
        <button className="icon-btn tip-down" data-tip="Yinele" data-key="Ctrl Y" aria-label="Yinele" disabled={!future.length} onClick={redo}><Redo2 size={17} /></button>
      </div>
      <div className="pointer-events-none absolute inset-x-0 text-center font-medium">
        {projectName(path)}
        {dirty && <span className="ml-2 font-normal text-faint">kaydedilmedi</span>}
      </div>
      <button className="no-drag btn btn-primary ml-auto" disabled={!hasClips} onClick={() => { engine.pause(); useEditor.setState({ exportOpen: true }) }}>
        <Upload size={15} strokeWidth={2.4} /> Dışa aktar
      </button>
    </header>
  )
}
