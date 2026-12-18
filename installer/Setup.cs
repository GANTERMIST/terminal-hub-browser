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
                    "settings-server.mjs","permissions.html","dashboard.html","open-settings.vbs","docs/ARCHITECTURE.html","docs/PREVIEW15.md","docs/PREVIEW20.md",
                    "agent/project.json","agent/integrity.json","agent/updates.mjs","agent/monitor.mjs","agent/transport.mjs","agent/polling.mjs",
                    "agent/jobs.mjs","agent/result-outbox.mjs","agent/windows-tools.mjs","agent/Tray.ps1","agent/actions.mjs","agent/admin.mjs","agent/process-sessions.mjs","agent/background-agent.vbs",
                    "agent/codex-consent.py","agent/codex-workspace.mjs","agent/configured-mcp.py","agent/consent_terminal.py","agent/desktop.py",
                    "agent/usage_history.py","agent/diagnostics.mjs","agent/network-diagnostics.mjs","agent/hub-agent.mjs","agent/LICENSE","agent/NOTICE","agent/package-lock.json",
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
    // Демо: Сохраняет ключ выбранного устройства под защитой DPAPI текущего пользователя. Адрес Worker сохраняется отдельно.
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
        static readonly Color Ink=ColorTranslator.FromHtml("#102A43");
        static readonly Color Muted=ColorTranslator.FromHtml("#627D98");
        static readonly Color Background=ColorTranslator.FromHtml("#F5F7FA");
        static readonly Color Border=ColorTranslator.FromHtml("#D9E2EC");
        static readonly Color Accent=ColorTranslator.FromHtml("#2563EB");
        static readonly Color Sidebar=ColorTranslator.FromHtml("#102A43");
        const int FieldWidth=630;
        public Wizard() {
            Text="Terminal Hub | установка и настройка"; ClientSize=new Size(980,720); MinimumSize=new Size(860,680);
            StartPosition=FormStartPosition.CenterScreen; Font=new Font("Segoe UI",9.5f); BackColor=Background;
            AutoScaleMode=AutoScaleMode.Font; FormBorderStyle=FormBorderStyle.FixedSingle; MaximizeBox=false;

            var root=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=2,RowCount=1,BackColor=Background,Margin=Padding.Empty};
            root.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,238));root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            Controls.Add(root);

            var sidebar=new Panel{Dock=DockStyle.Fill,BackColor=Sidebar,Margin=Padding.Empty};
            root.Controls.Add(sidebar,0,0);
            var mark=new Label{Text="›_",AutoSize=true,ForeColor=ColorTranslator.FromHtml("#8DE0B4"),Font=new Font("Consolas",20,FontStyle.Bold),Location=new Point(22,29)};
            sidebar.Controls.Add(mark);
            var brand=new Label{Text="Terminal Hub",AutoSize=true,ForeColor=Color.White,Font=new Font("Segoe UI",18,FontStyle.Bold),Location=new Point(19,71)};
            sidebar.Controls.Add(brand);
            var sideText=new Label{Text="Клиент для Windows",AutoSize=true,ForeColor=ColorTranslator.FromHtml("#B8C9D9"),Location=new Point(23,110)};
            sidebar.Controls.Add(sideText);
            AddSidebarStep(sidebar,"01","Устройство",193,url);
            AddSidebarStep(sidebar,"02","Подключение",244,route);
            AddSidebarStep(sidebar,"03","Разрешения",295,profile);
            var sideHint=new Label{Text="Ключ устройства хранится в профиле Windows в зашифрованном виде (DPAPI).",AutoSize=true,MaximumSize=new Size(186,0),ForeColor=ColorTranslator.FromHtml("#B8C9D9"),Font=new Font("Segoe UI",9),Location=new Point(23,590)};
            sidebar.Controls.Add(sideHint);

            var main=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=1,RowCount=3,BackColor=Background,Padding=new Padding(34,25,34,16)};
            main.RowStyles.Add(new RowStyle(SizeType.Absolute,74));main.RowStyles.Add(new RowStyle(SizeType.Percent,100));main.RowStyles.Add(new RowStyle(SizeType.Absolute,64));
            root.Controls.Add(main,1,0);
            var header=new Panel{Dock=DockStyle.Fill};
            var title=new Label{Text="Подключите устройство",AutoSize=true,ForeColor=Ink,Font=new Font("Segoe UI",19,FontStyle.Bold),Location=new Point(0,0)};
            header.Controls.Add(title);
            var subtitle=new Label{Text="Выберите устройство и настройте доступ к нему.",AutoSize=true,ForeColor=Muted,Font=new Font("Segoe UI",9.5f),Location=new Point(2,39)};
            header.Controls.Add(subtitle);
            var badge=new Label{Text="PREVIEW "+Assembly.GetExecutingAssembly().GetName().Version.Revision,Width=104,Height=28,BackColor=ColorTranslator.FromHtml("#E8F0FF"),ForeColor=Accent,Font=new Font("Segoe UI",8,FontStyle.Bold),TextAlign=ContentAlignment.MiddleCenter,Location=new Point(536,9)};
            header.Controls.Add(badge);
            main.Controls.Add(header,0,0);

            panel.Dock=DockStyle.Fill; panel.FlowDirection=FlowDirection.TopDown; panel.WrapContents=false; panel.AutoScroll=true; panel.Padding=new Padding(0,0,12,10); panel.BackColor=Background;
            main.Controls.Add(panel,0,1);
            AddSection("Устройство");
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
            device.SelectedIndex=0; AddPair("Адрес сервера (HTTPS)",url,446,"Имя устройства",device);
            key.UseSystemPasswordChar=true;key.MaxLength=64;AddField("Ключ устройства (64 символа)",key);
            AddCheck(reuse,"Использовать сохранённый ключ");reuse.CheckedChanged+=(s,e)=>key.Enabled=!reuse.Checked;
            AddSection("Подключение");
            route.DropDownStyle=ComboBoxStyle.DropDownList;route.Items.AddRange(new object[]{"Унаследовать текущий прокси","Напрямую по HTTPS","Явный HTTP-прокси"});route.SelectedIndex=0;
            AddPair("Способ подключения",route,292,"Адрес прокси с портом",proxy);proxy.Enabled=false;route.SelectedIndexChanged+=(s,e)=>proxy.Enabled=route.SelectedIndex==2;
            AddSection("Разрешения и запуск");
            profile.DropDownStyle=ComboBoxStyle.DropDownList;profile.Items.AddRange(new object[]{"Только диагностика","Диагностика + рабочий стол"});profile.SelectedIndex=0;AddField("Локальный профиль разрешений",profile);
            AddCheck(startup,"Запускать агент при входе в Windows");
            AddCheck(logs,"Открыть окно журнала после установки");
            AddHint("В консоли нажмите 2 один раз, чтобы включить Auto. Выбор сохранится при перезапуске. Клавиша 1 возвращает ручное подтверждение.");

            var footer=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=2,RowCount=1,BackColor=Color.White,Padding=new Padding(0,12,0,0)};
            footer.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,36));footer.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,64));
            status.AutoSize=true;status.MaximumSize=new Size(224,46);status.ForeColor=Muted;status.Font=new Font("Segoe UI",8.5f);status.Padding=new Padding(0,8,0,0);footer.Controls.Add(status,0,0);
            var row=new FlowLayoutPanel{Dock=DockStyle.Fill,Height=44,FlowDirection=FlowDirection.LeftToRight,WrapContents=false};
            Button install=new Button{Text="Установить",Width=132,Height=36,BackColor=Accent,ForeColor=Color.White,FlatStyle=FlatStyle.Flat,Font=new Font("Segoe UI",9,FontStyle.Bold),Margin=new Padding(8,0,0,0)};install.FlatAppearance.BorderSize=0;install.Click+=(s,e)=>Install();
            Button manage=new Button{Text="Управление",Width=122,Height=36,BackColor=Color.White,ForeColor=Ink,FlatStyle=FlatStyle.Flat,Font=new Font("Segoe UI",9),Margin=new Padding(8,0,0,0)};manage.FlatAppearance.BorderColor=Border;manage.Click+=(s,e)=>Manage();
            Button guide=new Button{Text="Руководство",Width=122,Height=36,BackColor=Color.White,ForeColor=Ink,FlatStyle=FlatStyle.Flat,Font=new Font("Segoe UI",9),Margin=new Padding(8,0,0,0)};guide.FlatAppearance.BorderColor=Border;guide.Click+=(s,e)=>Guide();
            row.Controls.AddRange(new Control[]{guide,manage,install});footer.Controls.Add(row,1,0);main.Controls.Add(footer,0,2);
        }
        void AddSidebarStep(Panel sidebar,string number,string text,int top,Control target) {
            var step=new Button{Text=number+"     "+text,FlatStyle=FlatStyle.Flat,Location=new Point(15,top),
                Size=new Size(208,41),TextAlign=ContentAlignment.MiddleLeft,Padding=new Padding(7,0,0,0),
                ForeColor=ColorTranslator.FromHtml("#D8E6F3"),BackColor=Sidebar,Cursor=Cursors.Hand,TabStop=false};
            step.FlatAppearance.BorderSize=0;
            step.FlatAppearance.MouseOverBackColor=ColorTranslator.FromHtml("#234765");
            step.Click+=(s,e)=>target.Focus();
            sidebar.Controls.Add(step);
            panel.ControlAdded+=(s,e)=>{
                Control field=e.Control;
                if(!(field is Label)){
                    field.Enter+=(o,a)=>{
                        Control active=field;
                        if(field.Contains(url)) active=url;
                        if(field.Contains(route)) active=route;
                        bool current=target==active || (target==url && (active==key || active==reuse))
                            || (target==profile && (active==startup || active==logs));
                        step.BackColor=current?ColorTranslator.FromHtml("#1D405D"):Sidebar;
                        step.ForeColor=current?ColorTranslator.FromHtml("#9CF0D2"):Color.White;
                    };
                }
            };
        }
        void AddSection(string title) {
            panel.Controls.Add(new Label{Text=title,AutoSize=true,ForeColor=Ink,Font=new Font("Segoe UI",11,FontStyle.Bold),Margin=new Padding(0,10,0,5)});
        }
        void AddPair(string first,Control left,int width,string second,Control right) {
            var block=new Panel{Width=FieldWidth,Height=57,Margin=new Padding(0,0,0,2)};
            foreach(Control field in new[]{left,right}) {
                int x=field==left?0:width+18;
                block.Controls.Add(new Label{Text=field==left?first:second,Location=new Point(x,0),AutoSize=true,
                    ForeColor=Ink,Font=new Font("Segoe UI",9)});
                field.Location=new Point(x,22);
                field.Width=x==0?width:FieldWidth-x;
                field.BackColor=Color.White;
                if(field is TextBox)((TextBox)field).BorderStyle=BorderStyle.FixedSingle;
                block.Controls.Add(field);
            }
            panel.Controls.Add(block);
        }
        void AddLabel(string s,int size,bool bold) {panel.Controls.Add(new Label{Text=s,AutoSize=true,MaximumSize=new Size(FieldWidth,0),ForeColor=Ink,Font=new Font("Segoe UI",size,bold?FontStyle.Bold:FontStyle.Regular),Margin=new Padding(0,3,0,4)});}
        void AddField(string caption,Control c){AddLabel(caption,9,false);c.Width=FieldWidth;c.Height=31;c.Margin=new Padding(0,0,0,8);c.BackColor=Color.White;if(c is TextBox)((TextBox)c).BorderStyle=BorderStyle.FixedSingle;panel.Controls.Add(c);}
        void AddCheck(CheckBox c,string text){c.Text=text;c.AutoSize=true;c.ForeColor=Ink;c.Font=new Font("Segoe UI",9);c.Margin=new Padding(0,2,0,7);panel.Controls.Add(c);}
        void AddHint(string text){panel.Controls.Add(new Label{Text=text,AutoSize=true,MaximumSize=new Size(FieldWidth,0),ForeColor=Muted,Font=new Font("Segoe UI",8.5f),Padding=new Padding(12,9,12,9),BackColor=ColorTranslator.FromHtml("#EEF4FF"),Margin=new Padding(0,8,0,18)});}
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
                status.Text="Проверяем связь и консоль…";Refresh();
                int code=RunPS(Path.Combine(dir,"Install.ps1"),args);
                if(code!=0)throw new InvalidOperationException("Установщик завершился с кодом "+code+". Предыдущая регистрация восстанавливается.");
                installed=true;File.WriteAllText(Marker,dir,new UTF8Encoding(false));
                status.Text="Установлено: "+dir;
                if(logs.Checked)Process.Start(new ProcessStartInfo("notepad.exe",Quote(Path.Combine(State,"agent.log"))){UseShellExecute=true});
                MessageBox.Show("Агент подключён. Текущий режим подтверждения можно проверить в консоли Terminal Hub.");
            } catch(Exception ex) {
                if(registered&&!installed){try{Restore(keyPath,oldKey);Restore(urlPath,oldUrl);}catch{MessageBox.Show("Не удалось восстановить файлы регистрации; обратитесь к администратору.");}}
                status.Text=ex.Message;MessageBox.Show(ex.Message,"Ошибка");
            }
        }
    }
}
