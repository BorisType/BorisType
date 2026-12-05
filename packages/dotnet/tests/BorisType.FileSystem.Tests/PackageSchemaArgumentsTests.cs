using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using BorisType.CliTransport;
using Xunit;

namespace BorisType.FileSystem.Tests;

public class PackageSchemaArgumentsTests
{
    [Theory]
    [InlineData("list", """{"offset":2,"limit":1}""")]
    [InlineData("get", """{"schemaId":"Regional_2026","offset":0,"limit":1000}""")]
    [InlineData("save", """{"name":"Новая схема","settings":{"customTemplates":["cost_center"],"files":[{"code":"assets","type":"custom_file","url":"x-local://custom/future.zip","baseUrl":"x-local://custom/assets/"}]}}""")]
    [InlineData("save", """{"schemaId":"Regional_2026","editable":[{"id":"18446744073709551615","editable":false}]}""")]
    [InlineData("add", """{"schemaId":"Regional_2026","objectIds":["18446744073709551615"],"includeCategories":false,"includeFiles":true,"includeRelatedObjects":false,"includeAssessmentItems":false}""")]
    [InlineData("remove", """{"schemaId":"Regional_2026","objectIds":["18446744073709551615"]}""")]
    [InlineData("delete", """{"schemaId":"Regional_2026"}""")]
    public void Accepts_schema_operations(string operation, string json)
    {
        var request = JsonNode.Parse(json)!.AsObject();
        if (operation != "get" && request.ContainsKey("schemaId"))
        {
            const string expected = "<schemas>версия</schemas>";
            request["expected"] = expected;
            request["revision"] = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(expected)));
        }
        PackageArguments.ValidateSchema(operation, request);
    }

    [Theory]
    [InlineData("save", """{}""")]
    [InlineData("save", """{"schemaId":"existing","name":"updated"}""")]
    [InlineData("save", """{"name":"new","editable":[]}""")]
    [InlineData("save", """{"name":"new","revision":"unexpected"}""")]
    [InlineData("save", """{"name":"new","settings":{"operation":"get"}}""")]
    [InlineData("save", """{"name":"new","settings":{"files":[{"code":"file","type":"web","url":"x-local://assets/../other"}]}}""")]
    [InlineData("save", """{"name":"new","settings":{"files":[{"code":"file","type":"web","url":"file:///staged"}]}}""")]
    [InlineData("delete", """{"schemaId":"existing","expected":"snapshot","revision":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}""")]
    [InlineData("list", """{"offset":0,"limit":1001}""")]
    public void Rejects_invalid_arguments_before_native_dispatch(string operation, string json) =>
        Assert.Throws<InvalidDataException>(() => PackageArguments.ValidateSchema(operation, JsonNode.Parse(json)!.AsObject()));
}
