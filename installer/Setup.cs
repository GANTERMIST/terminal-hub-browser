using System;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using System.Drawing;

internal static class Program {
    static string State = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TerminalHub");
    static string BaseDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TerminalHubClient");
    static string Marker = Path.Combine(BaseDir,"installed.txt");
    [STAThread] static int Main(string[] args) {
        if(args.Length==1 && args[0]=="--self-test") {
            using(var s=Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            using(var z=new ZipArchive(s,ZipArchiveMode.Read)) {
                string[] required={
                    "Hub.ps1","Install.ps1","Watchdog.ps1","background-watchdog.pyw","policy.mjs","devices.mjs","admin-tools.mjs","README.md",
                    "settings-server.mjs","permissions.html","dashboard.html","open-settings.vbs","docs/ARCHITECTURE.html",
                    "agent/project.json","agent/integrity.json","agent/updates.mjs","agent/monitor.mjs","agent/transport.mjs","agent/polling.mjs",
                    "agent/jobs.mjs","agent/windows-tools.mjs","agent/Tray.ps1","agent/actions.mjs","agent/admin.mjs","agent/background-agent.vbs",
                    "agent/codex-consent.py","agent/codex-workspace.mjs","agent/configured-mcp.py","agent/consent_terminal.py","agent/desktop.py",
                    "agent/usage_history.py","agent/diagnostics.mjs","agent/hub-agent.mjs","agent/LICENSE","agent/NOTICE","agent/package-lock.json",
                    "agent/package.json","agent/powershell-job.py","agent/runtime.mjs","agent/server.mjs","agent/smoke-test.mjs","agent/start-agent.ps1",
                    "agent/terminal-commands.mjs","agent/verify-codex-workspace.mjs","agent/local-mcp.json","permissions.json","permissions.diagnostics.json",
                    "devices.txt","Preflight.ps1","Manage.ps1","GUIDE.md"
                };
                foreach(var f in required) if(z.GetEntry(f)==null && z.GetEntry(f.Replace('/','\\'))==null) return 2;
                return 0;
            }
        }
        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new Wizard()); return 0;
    }
    static string Quote(string s) { if(s.Contains("\"")) throw new ArgumentException("Недопустимая кавычка"); return "\"" + s + "\""; }
    static int RunPS(string path,string args) {
        var p=Process.Start(new ProcessStartInfo("powershell.exe","-NoLogo -NoProfile -File "+Quote(path)+" "+args){UseShellExecute=true,WorkingDirectory=Path.GetDirectoryName(path)});
        p.WaitForExit(); return p.ExitCode;
    }
    static void Extract(string dir) {
        Directory.CreateDirectory(dir);
        using(var s=Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
        using(var z=new ZipArchive(s,ZipArchiveMode.Read)) {
            foreach(var e in z.Entries) {
                string name=e.FullName.Replace('/','\\');
                string dest=Path.GetFullPath(Path.Combine(dir,name));
                if(!dest.StartsWith(Path.GetFullPath(dir)+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Invalid archive path");
                if(String.IsNullOrEmpty(e.Name)) {Directory.CreateDirectory(dest);continue;}
                Directory.CreateDirectory(Path.GetDirectoryName(dest)); e.ExtractToFile(dest,false);
            }
        }
    }
    static void Restore(string path,byte[] prior) { if(prior==null) {if(File.Exists(path)) File.Delete(path);} else File.WriteAllBytes(path,prior); }
    static byte[] ReadPrior(string path) {return File.Exists(path)?File.ReadAllBytes(path):null;}
    static void Register(string device,string address,string secret,bool reuse) {
        Directory.CreateDirectory(State);
        var key=Path.Combine(State,device+".dpapi");
        if(!reuse) {
            byte[] raw=new byte[32];
            try {
                for(int i=0;i<32;i++) raw[i]=Convert.ToByte(secret.Substring(i*2,2),16);
                File.WriteAllBytes(key,ProtectedData.Protect(raw,null,DataProtectionScope.CurrentUser));
            } finally {Array.Clear(raw,0,raw.Length);}
        } else if(!File.Exists(key)) throw new InvalidOperationException("Сохранённый ключ для устройства не найден.");
        File.WriteAllText(Path.Combine(State,"url.txt"),address,new UTF8Encoding(false));
    }
    sealed class Wizard:Form {
        TextBox url=new TextBox(), key=new TextBox(), proxy=new TextBox();
        ComboBox device=new ComboBox(), route=new ComboBox(), profile=new ComboBox();
        CheckBox reuse=new CheckBox(), startup=new CheckBox(), logs=new CheckBox();
        Label status=new Label();
        FlowLayoutPanel panel=new FlowLayoutPanel();
        public Wizard() {
            Text="Terminal Hub | установка и настройка"; ClientSize=new Size(680,650); MinimumSize=new Size(650,640);
            StartPosition=FormStartPosition.CenterScreen; Font=new Font("Segoe UI",10);
            panel.Dock=DockStyle.Fill; panel.FlowDirection=FlowDirection.TopDown; panel.WrapContents=false; panel.AutoScroll=true; panel.Padding=new Padding(22);
            Controls.Add(panel);
            AddLabel("Terminal Hub",19,true);
            AddLabel("Подключение к вашему зарегистрированному серверу. Auto включается при запуске и работает до ручного отключения.",10,false);
            AddField("Адрес сервера HTTPS (workers.dev)",url);
            try {url.Text=File.ReadAllText(Path.Combine(State,"url.txt")).Trim();}catch{}
            device.DropDownStyle=ComboBoxStyle.DropDownList;using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            using(var zip=new ZipArchive(stream,ZipArchiveMode.Read))
            using(var reader=new StreamReader(zip.GetEntry("devices.txt").Open())){
                string id;
                while((id=reader.ReadLine())!=null) {
                    if(!Regex.IsMatch(id,@"^[a-z][a-z0-9_]{0,30}$"))throw new InvalidDataException("Invalid device");
                    device.Items.Add(id);
                }
            }
            device.SelectedIndex=0; AddField("Зарегистрированное имя устройства",device);
            key.UseSystemPasswordChar=true;key.MaxLength=64;AddField("Ключ устройства (64 шестнадцатеричных символа)",key);
            reuse.Text="Использовать ранее сохранённый ключ DPAPI";reuse.AutoSize=true;panel.Controls.Add(reuse);reuse.CheckedChanged+=(s,e)=>key.Enabled=!reuse.Checked;
            route.DropDownStyle=ComboBoxStyle.DropDownList;route.Items.AddRange(new object[]{"Унаследовать текущий прокси","Прямое HTTP-подключение","Явный HTTP-прокси"});route.SelectedIndex=0;AddField("Сеть (не изменяет маршрутизацию VPN)",route);
            AddField("Прокси, например http://127.0.0.1:10809",proxy);proxy.Enabled=false;route.SelectedIndexChanged+=(s,e)=>proxy.Enabled=route.SelectedIndex==2;
            profile.DropDownStyle=ComboBoxStyle.DropDownList;profile.Items.AddRange(new object[]{"Только диагностика","Диагностика + рабочий стол"});profile.SelectedIndex=0;AddField("Локальный профиль разрешений",profile);
            startup.Text="Запускать при входе в Windows";startup.AutoSize=true;startup.Checked=false;panel.Controls.Add(startup);
            logs.Text="Открыть окно журнала после установки";logs.AutoSize=true;panel.Controls.Add(logs);
            AddLabel("Auto исполняет только разрешённые профилем действия без таймера. Режим можно отключить в консоли. Ключ шифруется DPAPI.",9,false);
            var row=new FlowLayoutPanel{Width=620,Height=44,FlowDirection=FlowDirection.LeftToRight};
            Button install=new Button{Text="Установить",Width=145,Height=35};install.Click+=(s,e)=>Install();
            Button manage=new Button{Text="Управление",Width=145,Height=35};manage.Click+=(s,e)=>Manage();
            Button guide=new Button{Text="Руководство",Width=145,Height=35};guide.Click+=(s,e)=>Guide();
            row.Controls.AddRange(new Control[]{install,manage,guide});panel.Controls.Add(row);
            status.AutoSize=true;status.MaximumSize=new Size(615,0);panel.Controls.Add(status);
        }
        void AddLabel(string s,int size,bool bold) {panel.Controls.Add(new Label{Text=s,AutoSize=true,MaximumSize=new Size(610,0),Font=new Font("Segoe UI",size,bold?FontStyle.Bold:FontStyle.Regular)});}
        void AddField(string caption,Control c){AddLabel(caption,10,false);c.Width=600;panel.Controls.Add(c);}
        void Guide(){try{string temp=Path.Combine(BaseDir,"guide-"+Guid.NewGuid().ToString("N"));Extract(temp);Process.Start(new ProcessStartInfo("notepad.exe",Quote(Path.Combine(temp,"GUIDE.md"))){UseShellExecute=true});}catch(Exception ex){MessageBox.Show(ex.Message);}}
        void Manage(){try{if(!File.Exists(Marker)) throw new InvalidOperationException("Установка этим мастером ещё не зарегистрирована.");string dir=File.ReadAllText(Marker).Trim();RunPS(Path.Combine(dir,"Manage.ps1"),"");}catch(Exception ex){MessageBox.Show(ex.Message);}}
        void Install(){
            string address=url.Text.Trim().TrimEnd('/'), dev=device.Text, secret=key.Text.Trim(), px=proxy.Text.Trim();
            if(!Regex.IsMatch(address,@"^https://[a-z0-9.-]+\.workers\.dev$",RegexOptions.IgnoreCase) || !Uri.IsWellFormedUriString(address,UriKind.Absolute)){MessageBox.Show("Укажите корректный HTTPS-адрес Workers.");return;}
            if(!reuse.Checked&&!Regex.IsMatch(secret,@"^[a-fA-F0-9]{64}$")){MessageBox.Show("Введите 64-символьный ключ устройства, выданный администратором хаба.");return;}
            if(route.SelectedIndex==2&&(!Regex.IsMatch(px,@"^https?://[a-zA-Z0-9.\-]+:[0-9]{1,5}$")||!Uri.IsWellFormedUriString(px,UriKind.Absolute))){MessageBox.Show("Укажите HTTP-прокси с портом.");return;}
            if(MessageBox.Show("Установка заменит задачи Terminal Hub в этом профиле Windows. Не запускайте её без разрешения владельца. Продолжить?","Подтверждение",MessageBoxButtons.YesNo,MessageBoxIcon.Warning)!=DialogResult.Yes)return;
            string keyPath=Path.Combine(State,dev+".dpapi"), urlPath=Path.Combine(State,"url.txt");
            byte[] oldKey=ReadPrior(keyPath), oldUrl=ReadPrior(urlPath); bool registered=false, installed=false;
            string dir=Path.Combine(BaseDir,"client-"+DateTime.UtcNow.ToString("yyyyMMdd-HHmmss")+"-"+Guid.NewGuid().ToString("N").Substring(0,6));
            try {
                status.Text="Подготовка файлов и проверка среды...";Refresh();
                Extract(dir);
                if(profile.SelectedIndex==0) File.Copy(Path.Combine(dir,"permissions.diagnostics.json"),Path.Combine(dir,"permissions.json"),true);
                int preflight=RunPS(Path.Combine(dir,"Preflight.ps1"),profile.SelectedIndex==1?"-Desktop":"");
                if(preflight!=0)throw new InvalidOperationException("Проверка зависимостей не пройдена. См. окно проверки и руководство.");
                registered=true;Register(dev,address.ToLowerInvariant(),secret,reuse.Checked);key.Clear();secret=null;
                string args="-Device "+dev;
                if(route.SelectedIndex==1)args+=" -Direct";
                if(route.SelectedIndex==2)args+=" -ProxyUrl "+Quote(px);
                args+=startup.Checked?" -AutoStart":" -NoAutoStart";
                status.Text="Установка агента; ожидается проверка связи и консоли управления.";Refresh();
                int code=RunPS(Path.Combine(dir,"Install.ps1"),args);
                if(code!=0)throw new InvalidOperationException("Установщик завершился с кодом "+code+". Предыдущая регистрация восстанавливается.");
                installed=true;File.WriteAllText(Marker,dir,new UTF8Encoding(false));
                status.Text="Установлено: "+dir;
                if(logs.Checked)Process.Start(new ProcessStartInfo("notepad.exe",Quote(Path.Combine(State,"agent.log"))){UseShellExecute=true});
                MessageBox.Show("Установка завершена. Auto включён до ручного отключения в консоли. Проверьте связь и журнал. Управление доступно в мастере.");
            } catch(Exception ex) {
                if(registered&&!installed){try{Restore(keyPath,oldKey);Restore(urlPath,oldUrl);}catch{MessageBox.Show("Не удалось восстановить файлы регистрации; обратитесь к администратору.");}}
                status.Text=ex.Message;MessageBox.Show(ex.Message,"Ошибка");
            }
        }
    }
}
