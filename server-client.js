// Adds new behavior to the captured pages without changing their archived HTML.
window.addEventListener('DOMContentLoaded', () => {
  const locale=location.pathname.match(/^\/(en|ar|de)(?:\/|$)/)?.[1];
  const prefix=locale?`/${locale}`:'';
  const messages={
    fa:{pending:'در حال ارسال…',success:'پیام شما ثبت شد.',failed:'ارسال ناموفق بود',city:'شهر'},
    en:{pending:'Sending…',success:'Your message was received.',failed:'Could not send your message',city:'City',required:'Please complete the required fields.',rateLimit:'Please wait before submitting again.',attachment:'Attachment exceeds 5 MB.'},
    ar:{pending:'جارٍ الإرسال…',success:'تم استلام رسالتك.',failed:'تعذر إرسال الرسالة',city:'المدينة',required:'يرجى إكمال الحقول المطلوبة.',rateLimit:'يرجى الانتظار قبل إعادة الإرسال.',attachment:'حجم المرفق يتجاوز 5 ميغابايت.'},
    de:{pending:'Wird gesendet…',success:'Ihre Nachricht wurde empfangen.',failed:'Nachricht konnte nicht gesendet werden',city:'Stadt',required:'Bitte füllen Sie die Pflichtfelder aus.',rateLimit:'Bitte warten Sie vor dem erneuten Senden.',attachment:'Der Anhang ist größer als 5 MB.'}
  }[locale||'fa'];
  document.querySelectorAll('.captcha-li').forEach(node => node.remove());
  document.querySelectorAll('form[action]').forEach(form => {
    const action=new URL(form.action).pathname;
    if(action==='/Search/Index') {
      form.addEventListener('submit',event=>{
        event.preventDefault(); event.stopImmediatePropagation();
        const term=new FormData(form).get('search')||'';
        location.href=prefix+'/search/?q='+encodeURIComponent(term);
      },true);
      return;
    }
    if(!['/Contact/SendComment','/Career/Send','/WorkWithUs/Send','/Products/SendComment'].includes(action)) return;
    const honeypot=document.createElement('input');
    honeypot.name='website'; honeypot.autocomplete='off'; honeypot.tabIndex=-1;
    honeypot.style.cssText='position:absolute;left:-9999px';
    form.append(honeypot);
    const status=document.createElement('p'); status.setAttribute('role','status'); status.style.margin='1rem 0';
    form.append(status);
    form.addEventListener('submit',async event=>{
      event.preventDefault(); event.stopImmediatePropagation();
      const data=new FormData(form);
      data.set('PagePath',location.pathname);
      status.textContent=messages.pending;
      try {
        const response=await fetch(action,{method:'POST',body:data});
        const result=await response.json();
        if(!response.ok) {
          const knownErrors={
            'Please complete the required fields':messages.required,
            'Please wait before submitting again':messages.rateLimit,
            'Attachment exceeds 5 MB':messages.attachment
          };
          throw new Error(locale ? knownErrors[result.error]||messages.failed : result.error||messages.failed);
        }
        status.textContent=locale?messages.success:(result.message||messages.success);
        form.reset();
      } catch(error) { status.textContent=error.message; }
    },true);
  });
  // The old dependent city selector calls an unavailable database. Accept a free-text city.
  if(new RegExp(`^${prefix}/(?:work-with-us|workwithus)(?:/|$)`,'i').test(location.pathname)) {
    const city=document.querySelector('#CityId');
    if(city) {
      const input=document.createElement('input');
      input.name='CityName'; input.placeholder=messages.city; input.className='form-control';
      city.insertAdjacentElement('afterend',input);
      city.style.display='none';
      window.getCity=()=>{};
      window.getState=()=>{};
    }
  }
});
