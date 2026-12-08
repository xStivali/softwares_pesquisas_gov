// Data civil (AAAA-MM-DD) no horário de Brasília; prazos dos editais são registrados nesse fuso.
export const brazilDate=(now=new Date())=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
export function statusOf(record,now=new Date()) {
  const text=String((record.manual_status && record.manual_status!=='auto' ? record.manual_status : null) || record.source_status || record.situacao || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const base={checked_at:record.source_checked_at || null,origin:record.source_checked_at ? 'fonte' : record.origin==='upload' ? 'documento/equipe' : 'acervo inicial',participation_kind:record.catalogo==='concursos' ? 'inscricoes' : 'propostas'};
  const result=(code,label,accepts=null,note='')=>({...base,code,label,accepts_proposals:record.catalogo==='concursos' ? null : accepts,accepts_registration:record.catalogo==='concursos' ? accepts : null,note});
  if(/cancel|revog|anulad/.test(text))return result('cancelado','Cancelado / revogado',false);
  if(/suspens/.test(text))return result('suspenso','Suspenso',false);
  if(/homolog|adjudic|resultado publicado/.test(text) || record.source_has_result===true)return result('homologado','Resultado publicado',false);
  if(record.manual_status==='encerrado')return result('encerrado','Encerrado — informado pela equipe',false);
  if(/encerrad|fechad/.test(text))return result('encerrado','Encerrado — informado pela fonte',false);
  const end=record.prazo || record.registration_end;
  const start=record.abertura_propostas || record.registration_start;
  const brazilDay=brazilDate(now);
  if(end && /^\d{4}-\d{2}-\d{2}/.test(end)) {
    const day=end.slice(0,10);
    if(day<brazilDay)return result('encerrado','Prazo encerrado',false,'Conforme o último prazo registrado.');
    if(end.length===10 && day===brazilDay)return result('a_confirmar','Prazo termina hoje; confirme o horário',null);
    const close=new Date(end.slice(0,16)+(end.length>10 ? ':00-03:00' : 'T23:59:59-03:00'));
    if(!Number.isNaN(close.getTime()) && close<=now)return result('encerrado','Prazo encerrado',false,'Conforme o último prazo registrado.');
    if(start) {
      const open=new Date(start.slice(0,16)+(start.length>10 ? ':00-03:00' : 'T00:00:00-03:00'));
      if(!Number.isNaN(open.getTime()) && open>now)return result('previsto','Recebimento ainda não iniciado',false);
    }
    if(record.source_checked_at && record.source_deadline_verified!==false)return result('aberto','Recebendo propostas',true,'Conforme os dados mais recentes da fonte.');
    return result('aberto_previsto',record.catalogo==='concursos' ? 'Inscrições previstas no prazo registrado' : 'Prazo de propostas vigente no documento',true,'Confirme na fonte se houve suspensão ou retificação.');
  }
  if(record.manual_status==='aberto')return result('aberto','Aberto — informado pela equipe',true);
  if(record.manual_status==='encerrado')return result('encerrado','Encerrado — informado pela equipe',false);
  return result('a_confirmar','Situação a confirmar',null,'O cadastro não permite confirmar o recebimento atual.');
}

export function withStatus(record,now=new Date()) {return {...record,status:statusOf(record,now)};}
