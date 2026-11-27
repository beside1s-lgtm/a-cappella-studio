import { HeaderBar } from './components/layout/HeaderBar';
import { VoiceSidebar } from './components/layout/VoiceSidebar';
import { MainStage } from './components/layout/MainStage';
import { InputToolbar } from './components/layout/InputToolbar';
import { KeyboardController } from './input/KeyboardController';
import { SamulToolbar } from './components/samulnori/SamulToolbar';
import { useEditor } from './store/projectStore';
// Background worker orchestration for take level and correction (stage 3).
import './dsp/takeProcessor';

export default function App() {
  const samul = useEditor((s) => s.project.mode === 'samulnori');
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <KeyboardController />
      <HeaderBar />
      <div className="flex min-h-0 flex-1">
        <VoiceSidebar />
        <MainStage />
      </div>
      {samul ? <SamulToolbar /> : <InputToolbar />}
    </div>
  );
}
