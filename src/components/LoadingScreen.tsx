import { Loader2 } from 'lucide-react';

export default function LoadingScreen({ text = '載入中…' }: { text?: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center">
      <div className="glass neu-raised flex items-center gap-3 rounded-2xl px-6 py-4 text-slate-600">
        <Loader2 className="h-5 w-5 animate-spin text-indigo-500" />
        <span className="text-sm font-medium">{text}</span>
      </div>
    </div>
  );
}
