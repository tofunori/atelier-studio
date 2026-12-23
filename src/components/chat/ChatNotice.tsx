import { useEffect, useRef, useState } from 'react';
import { CircleAlert, X } from 'lucide-react';
import { t } from '../../lib/i18n';
import { Spinner } from '../ui/Spinner';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import './ChatNotice.css';
export type ChatNoticeData = {
  /** Titre en tête de la ligne ; sans lui, le texte seul. */
  title?: string;
  text: string; kind?: 'connection'; requestType?: string; clientMessageId?: string;
  /** Envoi dont on ne sait pas s'il est arrivé : l'action le vérifie. */
  uncertain?: boolean;
  actionLabel?: string; onAction?: () => void;
  onDismiss?: () => void;
};
export function ChatNotice({notice}:{notice:ChatNoticeData}) {
  const [checking,setChecking]=useState(false);
  const [checked,setChecked]=useState(false), [timedOut,setTimedOut]=useState(false);
  const requested=useRef<ChatNoticeData | null>(null);
  useEffect(()=>{
    if(requested.current && requested.current !== notice){
      requested.current=notice;setChecking(false);setChecked(true);setTimedOut(false);
    }
  },[notice,checking]);
  useEffect(()=>{
    if(!checking)return;
    const timer=setTimeout(()=>{setChecking(false);setTimedOut(true);},8000);
    return ()=>clearTimeout(timer);
  },[checking]);
  const receipt=notice.requestType==='sendReceipt';
  const title=checking?t('notice.checking'):timedOut?t('notice.no-answer'):notice.uncertain&&checked?t('notice.still-uncertain'):notice.title;
  const text=checking?t('notice.checking-text'):timedOut?t('notice.no-answer-text'):notice.text;
  // Une ligne lisible au-dessus du compositeur (Thierry 2026-10-19) : le
  // « ! » de la barre du haut cachait le texte derrière une bulle et restait
  // affiché tant qu'on ne l'ouvrait pas pour cliquer sur la croix.
  return <div role="status" className="chat-notice-line" data-kind={notice.kind}>
    {checking ? <Spinner size={14} className="chat-notice-spinner" aria-hidden="true"/> : <CircleAlert className="chat-notice-icon" aria-hidden="true"/>}
    <p className="chat-notice-text" title={notice.text}>
      {title && <span className="chat-notice-title">{title}</span>}<span className="chat-notice-body">{text}</span>
      {receipt && <span className="chat-notice-hint">{t('notice.not-resent')}</span>}
    </p>
    {notice.onAction && <Button variant="ghost" size="sm" disabled={checking} onClick={()=>{
      if(receipt){requested.current=notice;setChecking(true);setTimedOut(false);}
      notice.onAction?.();
    }}>{checking?t('settings.checking'):notice.actionLabel || t('action.retry')}</Button>}
    {notice.onDismiss && <IconButton size="s" className="chat-notice-close" label={t('notice.dismiss')} onClick={notice.onDismiss}><X aria-hidden="true"/></IconButton>}
  </div>;
}
