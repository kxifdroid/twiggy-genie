import { useState } from "react";
import { Eye, EyeOff, ShieldCheck } from "lucide-react";
import { chatModels, validKey, type ChatModel, type PersonalAI } from "../../personal";
import { Dialog } from "./account";

export function KeyDialog({current,close,apply}:{current?:PersonalAI;close:()=>void;apply:(value?:PersonalAI)=>void}) {
  const [model,select]=useState<ChatModel>(current?.model ?? chatModels[0]);
  const [visible,reveal]=useState(false);
  const [error,report]=useState("");
  return <Dialog title="Bring your own API key (BYOK)" close={close}>
    <p>{current ? "Using your key for this tab. Leave the key blank to change just the model." :
      "Optional. Keep using Twiggy’s shared credits or connect your own OpenAI project."}</p>
    <form className="account keyForm" autoComplete="off" onSubmit={event=>{
      event.preventDefault();
      const field=event.currentTarget.querySelector("input")!;
      const key=field.value.trim() || current?.key;
      if(!key || !validKey(key)) return report("Enter a valid OpenAI project key starting with sk-. Admin keys aren’t supported.");
      field.value="";
      apply({key,model});
    }}>
      <label htmlFor="personal-key">{current?"Replace API key":"OpenAI API key"}</label>
      <div className="keyField">
        <input id="personal-key" type={visible?"text":"password"} autoComplete="off" autoCapitalize="none"
          spellCheck={false} maxLength={504} required={!current} placeholder={current?"Key connected · hidden":"sk-proj-…"}
          onChange={()=>report("")}/>
        <button type="button" className="icon" aria-label={visible?"Hide key":"Show key"}
          onClick={()=>reveal(!visible)}>{visible?<EyeOff size={17}/>:<Eye size={17}/>}</button>
      </div>
      {error && <span role="alert">{error}</span>}
      <label>Chat model
        <select value={model} onChange={e=>select(e.target.value as ChatModel)}>
          <option value="gpt-5.4-nano">GPT-5.4 nano · Lower cost</option>
          <option value="gpt-5-mini">GPT-5 mini</option>
          <option value="gpt-5.4-mini">GPT-5.4 mini</option>
          <option value="gpt-5.2">GPT-5.2</option>
          <option value="gpt-5.4">GPT-5.4</option>
        </select>
      </label>
      <aside>
        <strong><ShieldCheck size={17}/> Privacy and billing</strong>
        <p>This tab keeps your key in memory until you remove it, refresh or sign out. Twiggy doesn’t save it to browser storage, chat history or its database.</p>
        <p>Chat and cloud dictation send your key to Twiggy’s server, which uses it to contact OpenAI. OpenAI may receive recent chat, preferences, cart details or a recording you approve.</p>
        <p>OpenAI bills your project. Cloud dictation uses a separate transcription model. Key access is checked on use. There’s no automatic switch to shared credits.</p>
        <p>Only use a trusted device and server. Create a restricted <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">project key</a> and monitor usage. Remove it here and revoke it at OpenAI if exposed.</p>
      </aside>
      <div className="keyActions">
        {current && <button type="button" className="secondary" onClick={()=>apply()}>Remove key</button>}
        <button className="primary" type="submit">{current?"Apply changes":"Use my key"}</button>
      </div>
    </form>
  </Dialog>;
}
