use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{collections::HashSet, time::Duration};
use tauri::Url;

#[derive(Deserialize, Serialize)]
pub struct Level {
    env_level_name: String,
    envs: Vec<Environment>,
}

#[derive(Deserialize, Serialize)]
pub struct Environment {
    id: u64,
    env_code: String,
    env_name: String,
    #[serde(alias = "region_code")]
    region: String,
}

#[derive(Deserialize)]
struct PodPage {
    total_page: u32,
    data: Vec<Pod>,
}

#[derive(Deserialize)]
struct Pod {
    ip: Option<String>,
}

struct Client {
    host: Url,
    token: String,
    http: ureq::Agent,
}

impl Client {
    fn new(host: &str, token: String) -> Result<Self, String> {
        let host = Url::parse(host).map_err(|_| "请输入完整的 OnePaaS Host")?;
        if !matches!(host.scheme(), "https" | "http")
            || host.origin().ascii_serialization() + "/" != host.as_str()
        {
            return Err("Host 只应包含协议、主机和可选的端口".into());
        }
        let http = ureq::AgentBuilder::new()
            .redirects(0)
            .timeout(Duration::from_secs(15))
            .build();
        Ok(Self { host, token, http })
    }

    fn url(&self, segments: &[&str]) -> Url {
        let mut url = self.host.clone();
        url.path_segments_mut().unwrap().extend(segments);
        url
    }

    fn get<T: DeserializeOwned>(&self, url: &Url) -> Result<T, String> {
        self.http
            .get(url.as_str())
            .set("Onepaas-Api-Access-Token", &self.token)
            .call()
            .map_err(|err| match err {
                ureq::Error::Status(code, _) => format!("OnePaaS 返回 HTTP {code}"),
                ureq::Error::Transport(err) => format!("OnePaaS 连接失败：{err}"),
            })?
            .into_json()
            .map_err(|err| format!("OnePaaS 响应格式错误：{err}"))
    }

    fn environments(&self, service: &str) -> Result<Vec<Level>, String> {
        let url = self.url(&["proxy", "env", "v2", "app", service, "envtree"]);
        self.get(&url)
    }

    fn ips(&self, service: &str, env: Environment) -> Result<Vec<String>, String> {
        let base = self.url(&[
            "proxy",
            "iaas",
            "v1",
            "region",
            &env.region,
            "resource",
            "pod",
        ]);
        let group = format!("{service}_{}_{}_group", env.env_code, env.id);
        let mut ips = Vec::new();
        let mut seen = HashSet::new();
        for page in 1.. {
            let mut url = base.clone();
            url.query_pairs_mut()
                .append_pair("page", &page.to_string())
                .append_pair("size", "10")
                .append_pair("group", &group)
                .append_pair("external", "true")
                .append_pair("keyword", "");
            let result: PodPage = self.get(&url)?;
            for ip in result.data.into_iter().filter_map(|pod| pod.ip) {
                if !ip.is_empty() && seen.insert(ip.clone()) {
                    ips.push(ip);
                }
            }
            if page >= result.total_page {
                break;
            }
        }
        Ok(ips)
    }
}

#[tauri::command]
pub async fn system_node_envs(
    host: String,
    token: String,
    service: String,
) -> Result<Vec<Level>, String> {
    tauri::async_runtime::spawn_blocking(move || Client::new(&host, token)?.environments(&service))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn system_node_ips(
    host: String,
    token: String,
    service: String,
    env: Environment,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || Client::new(&host, token)?.ips(&service, env))
        .await
        .map_err(|err| err.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
        thread,
    };

    #[test]
    fn keeps_environment_groups_and_queries_selected_partition() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = Client::new(
            &format!("http://{}", server.local_addr().unwrap()),
            "test-token".into(),
        )
        .unwrap();
        let worker = thread::spawn(move || {
            let responses = [
                (
                    "/proxy/env/v2/app/demo/envtree",
                    r#"[{"env_level_name":"日常环境级别","envs":[{"id":1,"env_name":"测","env_code":"TE","region":"west"}]},{"env_level_name":"生产环境等级","envs":[{"id":7,"env_name":"沪","env_code":"PE","region":"east"}]}]"#,
                ),
                (
                    "/proxy/iaas/v1/region/west/resource/pod?page=1&size=10&group=demo_TE_1_group&external=true&keyword=",
                    r#"{"total_page":2,"data":[{"ip":"192.0.2.1","node_ip":"192.0.2.11"},{"ip":null}]}"#,
                ),
                (
                    "/proxy/iaas/v1/region/west/resource/pod?page=2&size=10&group=demo_TE_1_group&external=true&keyword=",
                    r#"{"total_page":2,"data":[{"ip":"192.0.2.1"},{"ip":"192.0.2.2"}]}"#,
                ),
            ];
            for (target, body) in responses {
                let (mut stream, _) = server.accept().unwrap();
                let headers = BufReader::new(&stream)
                    .lines()
                    .map(Result::unwrap)
                    .take_while(|line| !line.is_empty())
                    .collect::<Vec<_>>();
                assert_eq!(headers[0], format!("GET {target} HTTP/1.1"));
                assert!(
                    headers
                        .iter()
                        .any(|line| line
                            .eq_ignore_ascii_case("Onepaas-Api-Access-Token: test-token"))
                );
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            }
        });
        let mut levels = client.environments("demo").unwrap();
        assert_eq!(levels.len(), 2);
        assert_eq!(levels[0].env_level_name, "日常环境级别");
        assert_eq!(levels[1].envs[0].env_code, "PE");
        assert_eq!(
            client.ips("demo", levels[0].envs.remove(0)).unwrap(),
            ["192.0.2.1", "192.0.2.2"]
        );
        worker.join().unwrap();
    }
}
