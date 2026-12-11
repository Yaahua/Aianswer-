// No keys other than the publishable key belong in this client.
const backend = (() => {
  const config = window.DEEPTHINK;
  let client, channel, user;
  const messages = {
    BUSY:'还有问题或任务未完成，请先返回处理。', STALE:'任务已失效，请重新匹配。',
    INVITE:'邀请已失效、已被领取，或属于你自己。', LIMIT:'本题已延时一次。',
    QUESTION:'问题需为 1 至 2000 字。', ANSWER:'答案需为 1 至 5000 字。',
    RATE:'操作太频繁，请稍后再试。', MISSING:'该条记录已失效。'
  };
  async function connect(wake) {
    if (!config?.url || !config.key?.startsWith('sb_publishable_')) throw Error('尚未配置多人服务');
    if (!window.supabase) {
      await new Promise((resolve,reject)=>{
        const el=document.createElement('script');
        el.crossOrigin='anonymous';
        el.src='./vendor/supabase-2.120.0.js';
        el.integrity='sha384-52qrr4g2otI6DO3GY9aVkrMvpcIQmZsUFXzMF3SqV/x7cWDxfdXmNBaNj1lio1MV';
        el.onload=resolve;el.onerror=()=>reject(Error('实时组件加载失败'));
        document.head.append(el);
      });
    }
    client ??= window.supabase.createClient(config.url,config.key,{
      auth:{detectSessionInUrl:false,storageKey:'deepthink-'+config.url.split('.')[0].slice(8)}
    });
    const session=await client.auth.getSession();
    if (session.error) throw Error('身份验证失败，请重试');
    user=session.data.session?.user;
    if (!user) {
      const auth=await client.auth.signInAnonymously();
      if(auth.error)throw Error(auth.error.code==='anonymous_provider_disabled'?'尚未启用匿名登录':'匿名连接失败，请检查网络或项目设置');
      user=auth.data.user;
    }
    if(channel)await client.removeChannel(channel);
    channel=client.channel('dt-'+user.id).on('postgres_changes',
      {event:'*',schema:'public',table:'deepthink_events',filter:'owner=eq.'+user.id},wake).subscribe();
  }
  async function call(action,arg={}) {
    const {data,error}=await client.rpc('deepthink_rpc',{p_action:action,p_arg:arg})
      .abortSignal(AbortSignal.timeout(12000));
    if(error){
      const e=Error(messages[error.message] || (error.code==='PGRST202'?'数据库尚未初始化':'服务暂时不可用，请重试'));
      e.business=!!messages[error.message]; e.code=error.message;throw e;
    }
    return data;
  }
  return {connect,call,disconnect(){if(channel)client.removeChannel(channel);channel=null}};
})();
